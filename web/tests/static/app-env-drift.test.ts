/**
 * T75-03：APP_ENV 与 system_config.app_env 的本机只读比对。注入 fetch，不连库，不打印密钥。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realFetch, runDrift, type DriftInit } from '../../../scripts/ops/app-env-drift.mjs';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/ops/app-env-drift.mjs');
const SERVICE = 'service-key-sample';
const READ = '/rest/v1/system_config?key=eq.app_env&select=value';
const local = {
  APP_ENV: 'dev',
  SUPABASE_URL: 'http://127.0.0.1:55321',
  SUPABASE_SERVICE_ROLE_KEY: SERVICE,
};

function json(body: unknown): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(body) };
}

describe('app env drift', () => {
  it('一致时退出 0，只输出两个名字和值，请求是本机只读 GET', async () => {
    const calls: { url: string; init: DriftInit }[] = [];
    const result = await runDrift(local, async (url, init) => {
      calls.push({ url, init });
      return json([{ value: 'dev' }]);
    });
    expect(result.code).toBe(0);
    expect(result.text).toBe('APP_ENV: dev\napp_env: dev\n');
    expect(result.text).not.toContain(SERVICE);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://127.0.0.1:55321${READ}`);
    expect(calls[0]?.url).not.toContain(SERVICE);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(calls[0]?.init.headers).toEqual({ apikey: SERVICE, Accept: 'application/json' });
  });

  it('不一致时退出 1，只输出两个名字和值', async () => {
    const result = await runDrift(local, async () => json([{ value: 'production' }]));
    expect(result.code).toBe(1);
    expect(result.text).toBe('APP_ENV: dev\napp_env: production\n');
    expect(result.text).not.toContain(SERVICE);
    expect(result.text).not.toContain('55321');
  });

  it('行缺失或 json null 时退出 1', async () => {
    const missing = await runDrift(local, async () => json([]));
    expect(missing.code).toBe(1);
    expect(missing.text).toBe('APP_ENV: dev\napp_env: missing\n');
    expect(missing.text).not.toContain(SERVICE);
    const empty = await runDrift(local, async () => json([{ value: null }]));
    expect(empty.code).toBe(1);
    expect(empty.text).toBe('APP_ENV: dev\napp_env: missing\n');
  });

  it('非本机地址拒绝且不发请求', async () => {
    const calls: string[] = [];
    const result = await runDrift(
      { ...local, SUPABASE_URL: 'https://proj.example.test' },
      async (url) => {
        calls.push(url);
        return json([{ value: 'dev' }]);
      },
    );
    expect(result.code).toBe(1);
    expect(result.text).toBe('app-env-drift: fail non-local\n');
    expect(calls).toEqual([]);
    expect(result.text).not.toContain(SERVICE);
    expect(result.text).not.toContain('example.test');
  });

  it('沿用 db-lane 白名单：localhost 与 127.0.0.1 放行，其它地址不请求', async () => {
    for (const base of ['http://127.0.0.1:55321', 'http://localhost:55321']) {
      const calls: string[] = [];
      const result = await runDrift({ ...local, SUPABASE_URL: base }, async (url) => {
        calls.push(url);
        return json([{ value: 'dev' }]);
      });
      expect(result.code).toBe(0);
      expect(calls).toEqual([`${base}${READ}`]);
    }
    for (const url of [
      'http://[::1]:55321',
      'http://192.0.2.1:55321',
      'http://127.0.0.1:54329',
      'http://127.0.0.1:55322',
      'http://127.0.0.1:55321/rest/v1/',
    ]) {
      const calls: string[] = [];
      const result = await runDrift({ ...local, SUPABASE_URL: url }, async (got) => {
        calls.push(got);
        return json([{ value: 'dev' }]);
      });
      expect(result.code).toBe(1);
      expect(calls).toEqual([]);
      expect(result.text).not.toContain(SERVICE);
    }
  });

  it('未设置 APP_ENV 且库内为 production 时一致；旧式 JWT 才带 Bearer', async () => {
    const unset = {
      SUPABASE_URL: local.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: local.SUPABASE_SERVICE_ROLE_KEY,
    };
    const unsetResult = await runDrift(unset, async () => json([{ value: 'production' }]));
    expect(unsetResult.code).toBe(0);
    expect(unsetResult.text).toBe('APP_ENV: missing\napp_env: production\n');
    const drifted = await runDrift(unset, async () => json([{ value: 'dev' }]));
    expect(drifted.code).toBe(1);
    expect(drifted.text).toBe('APP_ENV: missing\napp_env: dev\n');

    const jwt = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.TESTONLY';
    const pub = 'sb_secret_TESTONLY';
    let auth = '';
    await runDrift({ ...local, SUPABASE_SERVICE_ROLE_KEY: jwt }, async (_url, init) => {
      auth = init.headers.Authorization ?? '';
      return json([{ value: 'dev' }]);
    });
    expect(auth).toBe(`Bearer ${jwt}`);
    const hidden = await runDrift({ ...local, APP_ENV: jwt }, async () => json([{ value: 'dev' }]));
    expect(hidden.text).not.toContain(jwt);
    expect(hidden.text).not.toContain('eyJ');
    auth = 'unset';
    await runDrift({ ...local, SUPABASE_SERVICE_ROLE_KEY: pub }, async (_url, init) => {
      auth = init.headers.Authorization ?? '';
      return json([{ value: 'dev' }]);
    });
    expect(auth).toBe('');
  });

  it('realFetch 拒绝非白名单地址，命令行同样不发请求', async () => {
    await expect(
      realFetch('https://proj.example.test/rest/v1/system_config?key=eq.app_env&select=value', {
        method: 'GET',
        headers: { apikey: SERVICE, Accept: 'application/json' },
        redirect: 'error',
      }),
    ).rejects.toThrow('fetch');
    const run = spawnSync(process.execPath, [SCRIPT], {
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
        APP_ENV: 'dev',
        SUPABASE_URL: 'https://proj.example.test',
        SUPABASE_SERVICE_ROLE_KEY: SERVICE,
      } as unknown as NodeJS.ProcessEnv,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('app-env-drift: fail non-local\n');
    expect(run.stdout).not.toContain(SERVICE);
    expect(run.stdout).not.toContain('example.test');
  });
});
