import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/health/route';
import { probeDatabase, setHealthConnect, setHealthProbe } from '@/server/health';

const VERSION = '9.9.9-q2305';
const SECRETS = {
  SUPABASE_URL: 'https://proj.example.test',
  SUPABASE_ANON_KEY: 'anon-secret-q2305',
  SUPABASE_SERVICE_ROLE_KEY: 'svc-secret-q2305',
  CRON_SECRET: 'cron-secret-q2305',
};

function plantEnv() {
  vi.stubEnv('NEXT_PUBLIC_APP_VERSION', VERSION);
  for (const [key, value] of Object.entries(SECRETS)) vi.stubEnv(key, value);
}

afterEach(() => {
  setHealthProbe(null);
  setHealthConnect(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function get(search = '', headers?: HeadersInit) {
  return GET(
    new Request('http://localhost/api/health' + search, {
      headers,
    }),
  );
}

function assertClosed(body: unknown, allowed: string[]) {
  expect(Object.keys(body as object).sort()).toEqual([...allowed].sort());
  const text = JSON.stringify(body);
  for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('Bearer');
  for (const key of Object.keys(body as object)) {
    expect(key).not.toMatch(
      /secret|password|token|key|env|config|supabase|credential|authorization/i,
    );
  }
}

describe('GET /api/health', () => {
  it('返回 200 {status:ok, version:NEXT_PUBLIC_APP_VERSION}', async () => {
    plantEnv();
    let probed = false;
    setHealthProbe(() => {
      probed = true;
      return Promise.resolve();
    });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({ status: 'ok', version: VERSION });
    expect(probed).toBe(false);
  });

  it('deep=1 数据库成功仍只有 status 和 version', async () => {
    plantEnv();
    let calls = 0;
    setHealthProbe(() => {
      calls += 1;
      return Promise.resolve();
    });
    const res = await get('?deep=1', { authorization: 'Bearer super-secret-token' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ status: 'ok', version: VERSION });
    expect(calls).toBe(1);
    assertClosed(body, ['status', 'version']);
    expect(JSON.stringify(body)).not.toContain('super-secret-token');
  });

  it('deep=1 数据库失败返回 503，响应和日志没有敏感字段', async () => {
    plantEnv();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setHealthProbe(() => Promise.reject(new Error('postgres://user:svc-secret-q2305@db/postgres')));
    const res = await get('?deep=1');
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: 'unavailable' });
    assertClosed(body, ['status']);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(JSON.stringify({ event: 'health_db_unavailable' }));
  });

  it('缺数据库环境变量时 deep=1 为 503，deep 不是 1 不查库', async () => {
    plantEnv();
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    const res = await get('?deep=1');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable' });
    let calls = 0;
    setHealthProbe(() => {
      calls += 1;
      return Promise.resolve();
    });
    const shallow = await get('?deep=0');
    expect(shallow.status).toBe(200);
    expect(calls).toBe(0);
  });

  it('openapi 2.3.9 把 /health 标成匿名且响应封闭', () => {
    const spec = fs.readFileSync(path.resolve(__dirname, '../../../../api/openapi.yaml'), 'utf8');
    expect(spec).toMatch(/version: 2\.3\.13/);
    expect(spec).toContain('operationId: getHealth');
    expect(spec).toMatch(/\/health:[\s\S]*?security: \[\]/);
    expect(spec).toContain('additionalProperties: false');
  });
});

describe('probeDatabase', () => {
  it('只用 anon 对 public_config 做一次 HEAD，上游错误不外泄', async () => {
    const limit = vi.fn().mockResolvedValue({ error: { message: 'svc-secret-q2305' } });
    const select = vi.fn(() => ({ limit }));
    const from = vi.fn(() => ({ select }));
    let seen: { url: string; key: string } | null = null;
    setHealthConnect((url, key) => {
      seen = { url, key };
      return { from };
    });
    const env = {
      SUPABASE_URL: 'https://db.test',
      SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-key',
    };
    const thrown = await probeDatabase(env).then(
      () => null,
      (err: unknown) => err,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('health_db_unavailable');
    expect(seen).toEqual({ url: 'https://db.test', key: 'anon-key' });
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith('public_config');
    expect(select).toHaveBeenCalledWith('key', { head: true, count: 'exact' });
    expect(limit).toHaveBeenCalledWith(1);
    setHealthConnect(() => {
      throw new Error('should not connect');
    });
    await expect(probeDatabase({ SUPABASE_URL: '', SUPABASE_ANON_KEY: 'anon' })).rejects.toThrow(
      'health_db_unavailable',
    );
  });
});
