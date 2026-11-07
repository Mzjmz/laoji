/**
 * T72-01：staging 只读健康检查。注入的 IO 不连云，不写库。
 * 不放宽 scripts/ops/health-check.mjs 的非本机拒绝。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { checkHttpUrl } from '../../../scripts/ops/health-check.mjs';
import {
  APPROVED,
  KEY_TABLES,
  assertReadOnly,
  readOnlySql,
  runHealth,
  type HealthIo,
} from '../../../scripts/staging/health-readonly.mjs';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/staging/health-readonly.mjs');
const REF = 'abcdefghijklmnopqrst';
const PASSWORD = 'pw-should-not-leak';
const ANON = 'anon-test-value';
const STAGING = {
  APP_ENV: 'staging',
  SUPABASE_URL: `https://${REF}.supabase.co`,
  SUPABASE_ANON_KEY: ANON,
  SUPABASE_DB_HOST: 'aws-0-ap-southeast-1.pooler.supabase.com',
  SUPABASE_DB_PORT: '5432',
  SUPABASE_DB_USER: `postgres.${REF}`,
  SUPABASE_DB_NAME: 'postgres',
  SUPABASE_DB_PASSWORD: PASSWORD,
};

function fakeIo(
  over: {
    stdout?: string;
    versions?: string[];
    available?: string;
    cron?: string;
    app?: string;
  } = {},
): HealthIo & { calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  const lines = [
    ...(over.versions ?? [...APPROVED]).map((version) => `version:${version}`),
    ...KEY_TABLES.map((table) => `table:${table}`),
    `app_env:${over.app ?? 'staging'}`,
    'avatars:private',
    `pg_cron_available:${over.available ?? '1'}`,
    'pg_cron_installed:1',
    `cron_job:${over.cron ?? 'quota_release_expired:*/5 * * * *'}`,
  ];
  const stdout = over.stdout ?? `${lines.join('\n')}\n`;
  return {
    calls,
    async fetch(url, headers) {
      calls.push({ op: 'fetch', url, headers });
      return 200;
    },
    spawn(args, input) {
      calls.push({ op: 'spawn', args, input });
      return { status: 0, stdout };
    },
  };
}

function cli(extra: Record<string, string>, args: string[] = []) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT']) env[key] = process.env[key];
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: REPO,
    windowsHide: true,
    env: { ...env, ...extra },
    timeout: 15000,
  });
}

describe('scripts/staging/health-readonly', () => {
  it('只读 SQL，并拒绝非 staging 与生产标记', async () => {
    const sql = readOnlySql(KEY_TABLES);
    expect(sql.includes('set session characteristics as transaction read only;\nbegin;\n')).toBe(
      true,
    );
    expect(sql.endsWith('rollback;\n')).toBe(true);
    assertReadOnly(sql);
    expect(() => assertReadOnly(`${sql}insert into profile values (1);\n`)).toThrow('sql');
    expect(APPROVED.join(',')).toBe(
      '0001,0002,0003,0004,0005,0006,0007,0008,0009,0010,0011,0012,0013,0014,0015,0016,0017,0021',
    );
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ ...STAGING, APP_ENV: 'dev' }, 'APP_ENV-not-staging'],
      [{ ...STAGING, APP_ENV: undefined }, 'APP_ENV-not-staging'],
      [{ ...STAGING, APP_ENV: 'production' }, 'APP_ENV=production'],
      [{ ...STAGING, APP_ENV: 'prod' }, 'APP_ENV=production'],
      [{ ...STAGING, VERCEL_ENV: 'production' }, 'VERCEL_ENV=production'],
      [{ ...STAGING, SUPABASE_URL: 'https://prod.supabase.co' }, 'production-marker'],
      [{ ...STAGING, SUPABASE_URL: 'https://my-production.example' }, 'production-marker'],
      [{ ...STAGING, PROD_PROJECT_REF: REF }, 'PROD_PROJECT_REF'],
      [{ ...STAGING, SUPABASE_URL: 'http://127.0.0.1:55321' }, 'bad-url'],
      [{ ...STAGING, SUPABASE_URL: `https://user:${PASSWORD}@${REF}.supabase.co` }, 'bad-url'],
      [{ ...STAGING, SUPABASE_DB_HOST: 'db.internal' }, 'bad-db-host'],
    ];
    for (const [env, reason] of cases) {
      const io = fakeIo();
      const result = await runHealth(env, io);
      expect(result.code, reason).toBe(1);
      expect(result.text).toContain(`env: fail ${reason}`);
      expect(result.text.includes(PASSWORD) || result.text.includes(REF)).toBe(false);
      expect(io.calls).toEqual([]);
    }
  });

  it('只读请求不含口令，失败时不泄漏探测正文', async () => {
    const io = fakeIo();
    const result = await runHealth(STAGING, io);
    expect(result.code).toBe(0);
    expect(result.text).toContain(`migrations: pass ${APPROVED.join(',')}`);
    expect(result.text).toContain('region: ap-southeast-1');
    expect(
      result.text.includes(PASSWORD) || result.text.includes(ANON) || result.text.includes(REF),
    ).toBe(false);
    const query = io.calls[1] as { args?: readonly string[]; input?: string };
    expect(query.args?.[5]).toBe('PGPASSWORD');
    expect(query.args?.join(' ')).not.toContain('PGPASSWORD=');
    expect(query.input).toBe(readOnlySql(KEY_TABLES));
    expect((await runHealth(STAGING, fakeIo({ available: '0', cron: 'absent' }))).text).toContain(
      'pg-cron: unavailable',
    );
    expect((await runHealth(STAGING, fakeIo({ app: 'production' }))).text).toContain(
      'app-env: fail production',
    );
    const hidden = await runHealth(STAGING, fakeIo({ app: 'secret-value' }));
    expect(hidden.text.includes('secret-value')).toBe(false);
    const leaked = await runHealth(STAGING, fakeIo({ stdout: 'version:CANARY-SHOULD-NOT-LEAK\n' }));
    expect(leaked.text.includes('CANARY-SHOULD-NOT-LEAK')).toBe(false);
  });

  it('命令行拒绝生产标记，本地健康检查仍拒绝非本机', () => {
    const prod = cli({ APP_ENV: 'production', SUPABASE_URL: `https://${REF}.supabase.co` });
    expect(prod.status).toBe(1);
    expect(prod.stdout.includes(REF)).toBe(false);
    const dev = cli({ APP_ENV: 'dev', SUPABASE_URL: 'https://192.0.2.1' });
    expect(dev.stdout).toContain('APP_ENV-not-staging');
    expect(dev.stdout.includes('192.0.2.1')).toBe(false);
    const marker = cli({ APP_ENV: 'staging', SUPABASE_URL: 'https://prod.supabase.co' });
    expect(marker.stdout).toContain('production-marker');
    expect(cli({}, ['--apply']).status).toBe(2);
    expect(checkHttpUrl('https://example.supabase.co', '443').ok).toBe(false);
    expect(fs.readFileSync(path.join(REPO, 'scripts/ops/health-check.mjs'), 'utf8')).toContain(
      "reason: 'non-local'",
    );
  });
});
