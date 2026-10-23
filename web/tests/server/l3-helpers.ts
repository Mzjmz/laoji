import { MemoryRepo } from '@/server/kb/repo/memory';
import { setDeps } from '@/server/kb/context';
import type { Clock } from '@/server/kb/clock';
import type { RateLimitFn } from '@/server/kb/context';

/** L1 rate-limit.ts 的替身：测试里可改 RATE.next 模拟超限。 */
export const RATE: {
  next: { ok: boolean; retryAfterSec: number };
  calls: Parameters<RateLimitFn>[0][];
} = { next: { ok: true, retryAfterSec: 0 }, calls: [] };

export const U1 = '11111111-1111-4111-8111-111111111111';
export const U2 = '22222222-2222-4222-8222-222222222222';
export const NOW = { value: new Date('2026-10-28T04:00:00Z') };

/** 每个用例一套新的内存仓库；token 即 `t-<userId>`。 */
export function setup(): MemoryRepo {
  const repo = new MemoryRepo();
  for (const [id, email] of [
    [U1, 'a@example.com'],
    [U2, 'b@example.com'],
  ] as const) {
    repo.profiles.set(id, {
      id,
      email,
      nickname: null,
      avatar_url: null,
      target_roles: [],
      onboarded: true,
      status: 'active',
      created_at: '2026-10-20T00:00:00.000Z',
    });
  }
  const clock: Clock = { now: () => NOW.value };
  RATE.next = { ok: true, retryAfterSec: 0 };
  RATE.calls = [];
  setDeps({
    repo,
    clock,
    rateLimit: async (o) => {
      RATE.calls.push(o);
      return RATE.next;
    },
    tokens: {
      verify: async (t) =>
        t.startsWith('t-') && repo.profiles.has(t.slice(2)) ? t.slice(2) : null,
    },
  });
  return repo;
}

type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;
export async function call(
  h: unknown,
  method: string,
  opts: {
    user?: string | null;
    body?: unknown;
    query?: string;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  };
  if (opts.user !== null) headers.authorization = `Bearer t-${opts.user ?? U1}`;
  const req = new Request(`http://localhost/api/v1/x${opts.query ?? ''}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await (h as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试断言读取任意 JSON
    body: text ? (JSON.parse(text) as Record<string, any>) : null,
  };
}
