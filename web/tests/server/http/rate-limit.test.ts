import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearRateLimitMemory,
  memoryRateLimit,
  rateLimit,
} from '../../../src/server/http/rate-limit.js';
import { setServiceClient, type ServiceRpcClient } from '../../../src/server/db/supabase.js';
import { HttpError } from '../../../src/server/http/respond.js';

/** 只改本用例的 env，结束后还原，不动 tests/setup.ts。 */
function withEnv(
  patch: Record<string, string | undefined>,
  run: () => Promise<void>,
): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) prev[key] = process.env[key];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return run().finally(() => {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

afterEach(() => {
  clearRateLimitMemory();
  setServiceClient(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('rateLimit 内存窗口', () => {
  it('上限 3 时第 1–3 次放行、第 4 次拒绝且 retryAfterSec>0', async () => {
    vi.stubEnv('APP_ENV', 'dev');
    const key = 'ac-rl-3';
    for (let i = 1; i <= 3; i += 1) {
      const r = await rateLimit({ key, limit: 3, windowSec: 60 });
      expect(r, `第 ${i} 次`).toEqual({ ok: true, retryAfterSec: 0 });
    }
    const denied = await rateLimit({ key, limit: 3, windowSec: 60 });
    expect(denied.ok).toBe(false);
    expect(denied.retryAfterSec).toBeGreaterThan(0);
  });

  it('生产缺 service key 时 500 向上抛，不退回内存', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = { SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined };
    const cases: Record<string, string | undefined>[] = [
      { APP_ENV: undefined, VERCEL_ENV: undefined, ...missing },
      { APP_ENV: 'prod', VERCEL_ENV: undefined, ...missing },
      { APP_ENV: 'production', VERCEL_ENV: undefined, ...missing },
      { APP_ENV: 'Staging', VERCEL_ENV: undefined, ...missing },
      { APP_ENV: undefined, VERCEL_ENV: 'production', ...missing },
      { APP_ENV: 'staging', VERCEL_ENV: 'production', ...missing },
      { APP_ENV: 'dev', VERCEL_ENV: 'production', ...missing },
    ];
    for (const patch of cases) {
      await withEnv(patch, async () => {
        let err: unknown;
        try {
          await rateLimit({ key: 'prod-missing', limit: 1, windowSec: 60 });
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).code).toBe('INTERNAL_ERROR');
        expect((err as HttpError).status).toBe(500);
      });
    }
  });

  it('不同 key 独立，窗口结束后重新计数', () => {
    const t0 = 1_700_000_000_000;
    expect(memoryRateLimit({ key: 'a', limit: 1, windowSec: 10 }, t0).ok).toBe(true);
    expect(memoryRateLimit({ key: 'b', limit: 1, windowSec: 10 }, t0).ok).toBe(true);
    expect(memoryRateLimit({ key: 'a', limit: 1, windowSec: 10 }, t0 + 1000).ok).toBe(false);
    const again = memoryRateLimit({ key: 'a', limit: 1, windowSec: 10 }, t0 + 10_000);
    expect(again).toEqual({ ok: true, retryAfterSec: 0 });
  });
});

describe('rateLimit Postgres', () => {
  it('注入客户端后走 rate_limit_hit，超限 retryAfterSec>0', async () => {
    let n = 0;
    const client: ServiceRpcClient = {
      rpc: async (fn, args) => {
        expect(fn).toBe('rate_limit_hit');
        expect(args).toEqual({ p_key: 'pg', p_limit: 3, p_window_sec: 60 });
        n += 1;
        const ok = n <= 3;
        return { data: { ok, retry_after: ok ? 0 : 42 }, error: null };
      },
    };
    setServiceClient(client);
    for (let i = 1; i <= 3; i += 1) {
      expect(await rateLimit({ key: 'pg', limit: 3, windowSec: 60 })).toEqual({
        ok: true,
        retryAfterSec: 0,
      });
    }
    expect(await rateLimit({ key: 'pg', limit: 3, windowSec: 60 })).toEqual({
      ok: false,
      retryAfterSec: 42,
    });
    expect(n).toBe(4);
  });

  it('rpc 返回数组时取首行', async () => {
    setServiceClient({
      rpc: async () => ({ data: [{ ok: false, retry_after: 7 }], error: null }),
    });
    expect(await rateLimit({ key: 'arr', limit: 1, windowSec: 30 })).toEqual({
      ok: false,
      retryAfterSec: 7,
    });
  });
});
