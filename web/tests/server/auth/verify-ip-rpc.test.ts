import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { setAuthDeps } from '@/server/auth/deps';
import { createMockMailer, createMockOtp } from '@/server/auth/memory';
import { IP_WINDOW_MS, MSG, VERIFY_IP_LIMIT } from '@/server/auth/policy';
import { createSessionPort } from '@/server/auth/session';
import { createSupabaseAuthStore, type AuthDb } from '@/server/auth/supabase-store';
import type { AuthStore } from '@/server/auth/types';
import { ip, TERMS, verify } from './harness';

const IP_A = '203.0.113.30';
const IP_B = '203.0.113.31';
const clock = { now: () => new Date('2026-10-23T02:00:00.000Z') };

type Mode = 'count' | 'error' | 'throw' | 'bad';

function sharedRpc() {
  const counts = new Map<string, number>();
  const calls: Record<string, unknown>[] = [];
  const tables: string[] = [];
  const gate: { mode: Mode } = { mode: 'count' };
  const rpc: AuthDb['rpc'] = async (fn, args) => {
    calls.push({ fn, ...args });
    if (gate.mode === 'throw') throw new Error('connection reset secret');
    if (gate.mode === 'error')
      return { data: null, error: { message: 'rate_limit_hit boom-secret' } };
    if (gate.mode === 'bad') return { data: { ok: 1 }, error: null };
    const key = String(args.p_key);
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const ok = n <= Number(args.p_limit);
    return { data: { ok, retry_after: ok ? 0 : 900 }, error: null };
  };
  const db = (clientRpc: AuthDb['rpc']): AuthDb => ({
    rpc: clientRpc,
    from(table) {
      tables.push(table);
      const q = {
        select: () => q,
        insert: () => q,
        update: () => q,
        eq: () => q,
        is: () => q,
        gte: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: () =>
          Promise.resolve({
            data: table === 'public_config' ? { value: TERMS } : null,
            error: null,
          }),
        then: (
          onFulfilled?: ((value: { data: never[]; error: null }) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null,
        ) => Promise.resolve({ data: [], error: null as null }).then(onFulfilled, onRejected),
      };
      return q as unknown as ReturnType<AuthDb['from']>;
    },
  });
  return {
    calls,
    tables,
    gate,
    storeA: createSupabaseAuthStore(db(rpc)),
    storeB: createSupabaseAuthStore(db(rpc)),
  };
}

async function post(store: AuthStore, forwardedFor: string) {
  setAuthDeps({
    store,
    otp: createMockOtp(createMockMailer()),
    sessions: createSessionPort({ clock }),
    events: null,
    clock,
  });
  return verify(
    { email: 'new@example.com', code: '123456', agreed_terms_version: TERMS },
    ip(forwardedFor),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('supabase verify IP 固定窗口', () => {
  it('两个实例共用一个 RPC：实例 1 打满后实例 2 返回 429 auth.rate_limited', async () => {
    expect(IP_WINDOW_MS / 1000).toBe(3600);
    const { storeA, storeB, calls, tables } = sharedRpc();
    for (let i = 0; i < VERIFY_IP_LIMIT; i++) {
      const res = await post(storeA, IP_A);
      expect(res.status, `第 ${i + 1} 次`).toBe(400);
    }
    const before = tables.length;
    const blocked = await post(storeB, IP_A);
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({
      code: 'RATE_LIMITED',
      message: MSG.rate,
      details: { scope: 'verify_ip' },
    });
    expect(resolveError(blocked.json as ApiErrorBody).key).toBe('auth.rate_limited');
    expect(blocked.res.headers.get('retry-after')).toBe('900');
    expect(tables.slice(before)).toEqual(['public_config']);
    const other = await post(storeB, IP_B);
    expect(other.status).toBe(400);
    expect(calls).toHaveLength(VERIFY_IP_LIMIT + 2);
    for (const call of calls) {
      expect(call.fn).toBe('rate_limit_hit');
      expect(call.p_limit).toBe(VERIFY_IP_LIMIT);
      expect(call.p_window_sec).toBe(3600);
    }
    expect(calls[0]?.p_key).toBe(`otp_verify_ip:${IP_A}`);
    expect(calls.at(-1)?.p_key).toBe(`otp_verify_ip:${IP_B}`);
  });

  it('RPC 出错、抛错或返回坏行时 500，不退回内存窗', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const mode of ['error', 'throw', 'bad'] as const) {
      const world = sharedRpc();
      world.gate.mode = mode;
      const first = await post(world.storeA, IP_A);
      const second = await post(world.storeB, IP_A);
      expect(first.status, mode).toBe(500);
      expect(second.status, mode).toBe(500);
      expect(first.json).toMatchObject({ code: 'INTERNAL_ERROR', message: MSG.unavailable });
      expect(JSON.stringify(first.json)).not.toContain('boom-secret');
      expect(JSON.stringify(first.json)).not.toContain('connection reset');
    }
    expect(spy.mock.calls.flat().join('\n')).not.toContain('boom-secret');
    expect(spy.mock.calls.flat().join('\n')).not.toContain('connection reset');
  });

  it('数组行换成超限计数，addVerifyHit 不再打第二次 RPC', async () => {
    const calls: string[] = [];
    const store = createSupabaseAuthStore({
      from() {
        throw new Error('rate limit must not read a table');
      },
      rpc: async (fn, args) => {
        calls.push(fn);
        expect(args).toEqual({
          p_key: 'otp_verify_ip:203.0.113.8',
          p_limit: VERIFY_IP_LIMIT,
          p_window_sec: 3600,
        });
        return { data: [{ ok: false, retry_after: 9 }], error: null };
      },
    });
    expect(await store.verifyHits('203.0.113.8', 5_000)).toEqual({
      count: VERIFY_IP_LIMIT,
      oldestMs: 14_000,
    });
    await store.addVerifyHit('203.0.113.8', 5_000);
    expect(calls).toEqual(['rate_limit_hit']);
  });
});
