/**
 * T53-06：本地 Supabase 只读健康检查。--dry 与注入的 IO 不连库。
 * 不写库，不推迁移。附录 E 的证据行不改。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KEY_TABLES,
  assertSqlLines,
  compareHeads,
  portsLookLocal,
  readOnlySql,
  runCheck,
  type CheckIo,
} from '../../../scripts/ops/health-check.mjs';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/ops/health-check.mjs');
const MIGRATIONS = path.join(REPO, 'supabase/migrations');
const CONFIG = `
project_id = "laoji"
[api]
enabled = true
port = 55321
schemas = ["public", "graphql_public"]
[db]
port = 55322
shadow_port = 55320
[db.pooler]
port = 55329
`;
const NAMES = ['0001_base_kb_conversation.sql', '0002_jobcard_ppt_export.sql'];
const LOCAL = { SUPABASE_URL: 'http://127.0.0.1:55321' };

type Call = { op: string; url?: string; args?: readonly string[]; input?: string | null };

function liveStdout(versions = ['0001', '0002']): string {
  const lines = versions.map((version) => `version:${version}`);
  for (const table of KEY_TABLES) lines.push(`table:${table}`);
  return `${lines.join('\n')}\n`;
}

function fakeIo(over: { status?: number; stdout?: string; ports?: string } = {}): CheckIo & {
  calls: Call[];
} {
  const calls: Call[] = [];
  const ports =
    over.ports ?? JSON.stringify({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55322' }] });
  return {
    calls,
    configPath: 'config.toml',
    readText(file) {
      if (file !== 'config.toml') throw new Error('read');
      return CONFIG;
    },
    listMigrations() {
      return NAMES;
    },
    async fetch(url) {
      calls.push({ op: 'fetch', url });
      return over.status ?? 200;
    },
    spawn(args, input) {
      calls.push({ op: 'spawn', args, input });
      if (args[0] === 'inspect') return { status: 0, stdout: ports };
      return { status: 0, stdout: over.stdout ?? liveStdout() };
    },
  };
}

function cli(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PATHEXT: process.env.PATHEXT,
    NODE_ENV: process.env.NODE_ENV ?? 'test',
  };
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: REPO,
    windowsHide: true,
    env,
    timeout: 15000,
  });
}

describe('scripts/ops/health-check', () => {
  it('SQL 只含只读事务，写语句会被拒绝', () => {
    const sql = readOnlySql(KEY_TABLES);
    expect(sql.startsWith('begin;\nset local transaction_read_only = on;\n')).toBe(true);
    expect(sql.endsWith('rollback;\n')).toBe(true);
    assertSqlLines(sql);
    expect(() => assertSqlLines(`${sql}select 1;\n`)).toThrow('sql');
    expect(() => readOnlySql(['bad-name'])).toThrow('sql');
  });

  it('--dry 只核对本地 URL 和迁移文件，不连接', async () => {
    const io = fakeIo();
    const result = await runCheck(
      { ...LOCAL, DOCKER_HOST: 'tcp://192.0.2.1:2375', SUPABASE_DB_URL: undefined },
      io,
      { dry: true },
    );
    expect(result.code).toBe(0);
    expect(result.text).toBe(
      'mode: dry\nurl: pass\nmigration-head: pass 0002\ntables: skip\nhealth-check: pass\n',
    );
    expect(io.calls).toEqual([]);
  });

  it('非本机、带口令或查询串的 URL 直接失败，输出不含这些值', async () => {
    const remoteIo = fakeIo();
    const remote = await runCheck({ SUPABASE_URL: 'https://proj.example.test' }, remoteIo);
    expect(remote.code).toBe(1);
    expect(remote.text).toBe('mode: live\nurl: fail non-local\nhealth-check: fail\n');
    expect(remote.text).not.toContain('proj.example.test');
    expect(remoteIo.calls).toEqual([]);

    const secret = 'secret-health-q5306';
    const userIo = fakeIo();
    const userinfo = await runCheck(
      { SUPABASE_URL: `http://user:${secret}@127.0.0.1:55321` },
      userIo,
    );
    expect(userinfo.text).toContain('url: fail userinfo');
    expect(userinfo.text).not.toContain(secret);
    expect(userIo.calls).toEqual([]);

    const queryIo = fakeIo();
    const query = await runCheck(
      { SUPABASE_URL: `http://127.0.0.1:55321/?apikey=${secret}` },
      queryIo,
    );
    expect(query.text).toContain('url: fail path');
    expect(query.text).not.toContain(secret);
    expect(queryIo.calls).toEqual([]);

    const dbIo = fakeIo();
    const db = await runCheck(
      { ...LOCAL, SUPABASE_DB_URL: `postgresql://postgres:${secret}@db.internal:5432/postgres` },
      dbIo,
    );
    expect(db.code).toBe(1);
    expect(db.text).toContain('db-url: fail non-local');
    expect(db.text).not.toContain(secret);
    expect(dbIo.calls).toEqual([]);
  });

  it('端口不符、API 不可达或远程 DOCKER_HOST 时不执行查询', async () => {
    const portIo = fakeIo();
    const port = await runCheck({ SUPABASE_URL: 'http://127.0.0.1:54321' }, portIo);
    expect(port.text).toContain('url: fail port');
    expect(portIo.calls).toEqual([]);

    const down = fakeIo({ status: 503 });
    const unreachable = await runCheck(LOCAL, down);
    expect(unreachable.text).toContain('url: fail unreachable');
    expect(down.calls.map((call) => call.op)).toEqual(['fetch']);

    const remoteDocker = fakeIo();
    const refused = await runCheck({ ...LOCAL, DOCKER_HOST: 'tcp://192.0.2.1:2375' }, remoteDocker);
    expect(refused.text).toContain('db: fail docker-host');
    expect(remoteDocker.calls).toEqual([]);
  });

  it('本机容器上的迁移头和关键表 select 通过，查询在回滚的只读事务里', async () => {
    const io = fakeIo();
    const dbUrl = 'postgresql://postgres:local-secret@127.0.0.1:55322/postgres';
    const result = await runCheck({ ...LOCAL, SUPABASE_DB_URL: dbUrl }, io);
    expect(result.code).toBe(0);
    expect(result.text).toBe(
      'mode: live\nurl: pass\ndb-url: pass\nmigration-head: pass 0002\ntables: pass\nhealth-check: pass\n',
    );
    expect(result.text).not.toContain('local-secret');
    expect(io.calls[0]).toMatchObject({
      op: 'fetch',
      url: 'http://127.0.0.1:55321/auth/v1/health',
    });
    const inspect = io.calls[1];
    expect(inspect?.args).toEqual([
      'inspect',
      '--format',
      '{{json .NetworkSettings.Ports}}',
      'supabase_db_laoji',
    ]);
    const query = io.calls[2];
    expect(query?.args?.[0]).toBe('exec');
    expect(query?.args?.[2]).toBe('supabase_db_laoji');
    expect(query?.input).toBe(readOnlySql(KEY_TABLES));
    expect(query?.input).not.toContain('local-secret');
    expect(io.calls).toHaveLength(3);
  });

  it('迁移头不一致、异常版本或查询失败时不回显探针原文', async () => {
    const behind = fakeIo({ stdout: liveStdout(['0001']) });
    const mismatch = await runCheck(LOCAL, behind);
    expect(mismatch.code).toBe(1);
    expect(mismatch.text).toContain('migration-head: fail mismatch missing 0002');
    expect(mismatch.text).toContain('tables: pass');

    const canary = 'CANARY-SHOULD-NOT-LEAK';
    const bad = fakeIo({ stdout: `version:${canary}\n` });
    const leaked = await runCheck(LOCAL, bad);
    expect(leaked.text).toContain('db: fail query');
    expect(leaked.text).not.toContain(canary);

    const stopped = fakeIo({ stdout: liveStdout() });
    stopped.spawn = (args, input) => {
      stopped.calls.push({ op: 'spawn', args, input });
      if (args[0] === 'inspect') {
        return {
          status: 0,
          stdout: JSON.stringify({ '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55322' }] }),
        };
      }
      return { status: 1, stdout: canary };
    };
    const queryFail = await runCheck(LOCAL, stopped);
    expect(queryFail.text).toContain('db: fail query');
    expect(queryFail.text).not.toContain(canary);

    const compared = compareHeads(['0001'], [canary]);
    expect(compared.ok).toBe(false);
    if (!compared.ok) expect(compared.reason).toBe('fail version');
  });

  it('容器端口不在本机 config 的 db 端口上则不查询', async () => {
    const io = fakeIo({
      ports: JSON.stringify({ '5432/tcp': [{ HostIp: '203.0.113.5', HostPort: '55322' }] }),
    });
    const result = await runCheck(LOCAL, io);
    expect(result.text).toContain('db: fail container');
    expect(io.calls.map((call) => call.op)).toEqual(['fetch', 'spawn']);
    expect(io.calls[1]?.args?.[0]).toBe('inspect');
    expect(
      portsLookLocal(
        JSON.stringify({ '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '55322' }] }),
        '55322',
      ),
    ).toBe(true);
  });

  it('命令行 --dry 对仓库迁移头通过，且拒绝非本机和错误参数', () => {
    const names = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql'));
    const head = [...names].sort().at(-1)?.slice(0, 4);
    expect(head).toBe('0022');
    const dry = cli(['--dry'], { SUPABASE_URL: 'http://127.0.0.1:55321' });
    expect(dry.status).toBe(0);
    expect(dry.stdout).toBe(
      'mode: dry\nurl: pass\nmigration-head: pass 0022\ntables: skip\nhealth-check: pass\n',
    );
    expect(dry.stderr).toBe('');

    const refused = cli([], { SUPABASE_URL: 'https://192.0.2.1' });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe('mode: live\nurl: fail non-local\nhealth-check: fail\n');
    expect(refused.stdout).not.toContain('192.0.2.1');

    const missing = cli([]);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('url: fail missing');

    const usage = cli(['--dry', '--apply']);
    expect(usage.status).toBe(2);
    expect(usage.stdout).toBe('health-check: fail\n');

    const source = fs.readFileSync(SCRIPT, 'utf8');
    expect(source).not.toMatch(/db push|db reset|migration up|supabase db|git push/);
  });

  it.fails('DEFECT: 表探针的 LIMIT 写在 UNION 前，PostgreSQL 15 语法错误', () => {
    // DEFECT: `(select 1 from public.t limit 0 union all select 1)` 在 PostgreSQL 15 的 UNION 处语法错误。
    // 本机 supabase_db_laoji 的 psql 退出码 3（2026-11-07）。T72-01 不改 scripts/ops/health-check.mjs。
    const sql = readOnlySql(['profile']);
    expect(sql).not.toContain('limit 0 union all');
  });
});
