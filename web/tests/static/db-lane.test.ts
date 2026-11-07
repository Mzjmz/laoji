/**
 * T70-01：SQL 与 Supabase HTTP 预检。不连远程库，不打印密钥。
 * 日常无环境单测仍由 gate() 跳过。附录 E 的证据行不改。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HTTP_GAP,
  classifyHttp,
  classifySql,
  probeHeaders,
  realFetch,
  runLane,
} from '../../../scripts/ops/db-lane.mjs';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/ops/db-lane.mjs');
const KEY = 'anon-key-sample';
const SERVICE = 'service-key-sample';
const local = {
  SUPABASE_URL: 'http://127.0.0.1:55321',
  SUPABASE_ANON_KEY: KEY,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE,
};

const sqlOnly = async (host: string, port: number) => host === '127.0.0.1' && port === 54329;

describe('db lane preflight', () => {
  it('拒绝远程地址，不发起连接', async () => {
    const calls: string[] = [];
    const result = await runLane(
      { ...local, SUPABASE_URL: 'https://proj.example.test' },
      {
        mode: 'http',
        connect: sqlOnly,
        fetch: async (url: string) => {
          calls.push(url);
          return 200;
        },
      },
    );
    expect(result.code).toBe(1);
    expect(result.text).toBe('lane: http\nhttp: fail non-local\n');
    expect(calls).toEqual([]);
    expect(result.text).not.toContain('example.test');
    expect(result.text).not.toContain(KEY);
  });

  it('显式 HTTP 缺配置或服务不可达时失败', async () => {
    const missing = await runLane({}, { mode: 'http', connect: sqlOnly, fetch: async () => 200 });
    expect(missing.code).toBe(1);
    expect(missing.text).toBe('lane: http\nhttp: fail missing\n');
    const down = await runLane(local, {
      mode: 'http',
      connect: async () => false,
      fetch: async () => 0,
    });
    expect(down.code).toBe(1);
    expect(down.text).toContain('auth: fail unreachable');
    expect(down.text).toContain('postgrest: fail unreachable');
    expect(down.text).toContain('storage: fail unreachable');
    expect(down.text).not.toContain('tests/db 全通过');
  });

  it('本机合法配置放行，postgres 端口不能伪装成 SUPABASE_URL', async () => {
    const ok = await runLane(local, {
      mode: 'http',
      connect: async () => false,
      fetch: async () => 200,
    });
    expect(ok.code).toBe(0);
    expect(ok.text).toContain('auth: pass');
    expect(ok.text).toContain('postgrest: pass');
    expect(ok.text).toContain('storage: pass');
    expect(ok.text).toContain('tests/db: 未执行');
    expect(ok.text).not.toContain(KEY);
    expect(ok.text).not.toContain(SERVICE);
    expect(ok.text).not.toContain('tests/db 全通过');
    const calls: string[] = [];
    const disguised = await runLane(
      { ...local, SUPABASE_URL: 'http://127.0.0.1:54329' },
      {
        mode: 'http',
        connect: sqlOnly,
        fetch: async (url: string) => {
          calls.push(url);
          return 200;
        },
      },
    );
    expect(disguised.code).toBe(1);
    expect(disguised.text).toBe('lane: http\nhttp: fail postgres-port\n');
    expect(calls).toEqual([]);
    expect(classifySql({ host: 'localhost', port: 54329 }).ok).toBe(false);
    expect(classifySql({ host: '127.0.0.1', port: 5432 }).ok).toBe(false);
    expect(classifySql({ host: '10.0.0.8', port: 54329 }).ok).toBe(false);
    expect(
      classifyHttp({
        SUPABASE_URL: 'http://192.0.2.1:55321',
        SUPABASE_ANON_KEY: 'a',
        SUPABASE_SERVICE_ROLE_KEY: 'b',
      }).reason,
    ).toBe('non-local');
  });

  it('只有 SQL 时写明 HTTP 适配器未验证', async () => {
    const result = await runLane(
      { SUPABASE_SERVICE_ROLE_KEY: SERVICE },
      { mode: 'sql', connect: sqlOnly, fetch: async () => 200 },
    );
    expect(result.code).toBe(0);
    expect(result.text).toContain('sql: pass 127.0.0.1:54329');
    expect(result.text).toContain('Auth: 未探测');
    expect(result.text).toContain('PostgREST: 未探测');
    expect(result.text).toContain('Storage: 未探测');
    expect(result.text).toContain(HTTP_GAP);
    expect(result.text).not.toContain('tests/db 全通过');
    expect(result.text).not.toContain(SERVICE);
  });

  it('命令行显式 HTTP 缺配置以非零退出', () => {
    const run = spawnSync(process.execPath, [SCRIPT, '--http'], {
      encoding: 'utf8',
      cwd: REPO,
      windowsHide: true,
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        PATHEXT: process.env.PATHEXT,
      } as unknown as NodeJS.ProcessEnv,
    });
    expect(run.status).not.toBe(0);
    expect(run.stdout).toBe('lane: http\nhttp: fail missing\n');
  });

  it('legacy JWT 带 apikey 和 Bearer；新格式只带 apikey', async () => {
    const jwt = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.TESTONLY';
    const pub = 'sb_publishable_TESTONLY';
    const secret = 'sb_secret_TESTONLY';
    const rest = 'http://127.0.0.1:55321/rest/v1/';
    const storage = 'http://127.0.0.1:55321/storage/v1/status';
    const health = 'http://127.0.0.1:55321/auth/v1/health';
    expect(probeHeaders(rest, { SUPABASE_ANON_KEY: jwt })).toEqual({
      apikey: jwt,
      Authorization: `Bearer ${jwt}`,
    });
    expect(probeHeaders(storage, { SUPABASE_ANON_KEY: jwt })).toEqual({
      apikey: jwt,
      Authorization: `Bearer ${jwt}`,
    });
    expect(probeHeaders(rest, { SUPABASE_ANON_KEY: pub })).toEqual({ apikey: pub });
    expect(probeHeaders(storage, { SUPABASE_ANON_KEY: secret })).toEqual({ apikey: secret });
    expect(probeHeaders(rest, { SUPABASE_ANON_KEY: pub })).not.toHaveProperty('Authorization');
    expect(probeHeaders(rest, { SUPABASE_ANON_KEY: secret })).not.toHaveProperty('Authorization');
    expect(probeHeaders(rest, { SUPABASE_ANON_KEY: '' })).toEqual({});
    expect(probeHeaders(rest, {})).toEqual({});
    expect(probeHeaders(health, { SUPABASE_ANON_KEY: jwt })).toEqual({});
    expect(probeHeaders(health, { SUPABASE_ANON_KEY: pub })).toEqual({});
    await expect(
      realFetch('https://proj.example.test/rest/v1/', { SUPABASE_ANON_KEY: pub }),
    ).rejects.toThrow('fetch');
    await expect(
      realFetch('http://192.0.2.1:55321/rest/v1/', { SUPABASE_ANON_KEY: jwt }),
    ).rejects.toThrow('fetch');
    await expect(realFetch('http://127.0.0.1:54329/rest/v1/', {})).rejects.toThrow('fetch');
  });
});
