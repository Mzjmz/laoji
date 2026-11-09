import { afterEach, vi } from 'vitest';
import { POST as logoutRoute } from '@/app/api/v1/auth/logout/route';
import { POST as otpRoute } from '@/app/api/v1/auth/otp/route';
import { POST as refreshRoute } from '@/app/api/v1/auth/refresh/route';
import { POST as verifyRoute } from '@/app/api/v1/auth/verify/route';
import { TERMS_VERSION } from '@/lib/terms';
import { setAuthDeps } from '@/server/auth/deps';
import { createMemoryStore, createMockMailer, createMockOtp } from '@/server/auth/memory';
import { createSessionPort } from '@/server/auth/session';
import type { AuthDeps, ProfileRec } from '@/server/auth/types';
import type { EventRow } from '@/server/kb/repo/types';

// 生产判定默认安全（APP_ENV 未设即生产），走 mock 的 auth 测试显式声明 dev。只在 auth 测试局部设置，不动共享 tests/setup.ts。
vi.stubEnv('APP_ENV', 'dev');

export const TERMS = TERMS_VERSION;
type Route = (req: Request, ctx: unknown) => Promise<Response>;

export function harness(init?: {
  whitelist?: string[];
  profiles?: ProfileRec[];
  quotas?: { otp_email_daily?: number; otp_ip_hourly?: number };
  now?: Date;
}) {
  let now = init?.now ?? new Date('2026-10-23T02:00:00.000Z');
  const clock = { now: () => new Date(now.getTime()) };
  const mailer = createMockMailer();
  const store = createMemoryStore({
    whitelist: init?.whitelist ?? ['new@example.com', 'old@example.com', 'disabled@example.com'],
    profiles: init?.profiles,
    termsVersion: TERMS,
    quotas: init?.quotas,
  });
  const events: EventRow[] = [];
  const eventSink = {
    insertEvents: async (rows: EventRow[]) => {
      events.push(...rows);
    },
  };
  const deps: AuthDeps = {
    store,
    otp: createMockOtp(mailer),
    sessions: createSessionPort({ clock }),
    clock,
    events: eventSink,
  };
  setAuthDeps(deps);
  return {
    mailer,
    store,
    events,
    eventSink,
    setNow(next: Date) {
      now = next;
    },
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    now: () => now,
  };
}

afterEach(() => setAuthDeps(null));

export async function call(
  route: Route,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await route(
    new Request(`http://local${path}`, {
      method: 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    undefined,
  );
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  return { status: res.status, json, text, res };
}

export const otp = (body: unknown, headers?: Record<string, string>) =>
  call(otpRoute, '/api/v1/auth/otp', body, headers);
export const verify = (body: unknown, headers?: Record<string, string>) =>
  call(verifyRoute, '/api/v1/auth/verify', body, headers);
export const refresh = (body: unknown, headers?: Record<string, string>) =>
  call(refreshRoute, '/api/v1/auth/refresh', body, headers);
export const logout = (headers?: Record<string, string>) =>
  call(logoutRoute, '/api/v1/auth/logout', undefined, headers);

export function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

export function assertCookieFlags(res: Response) {
  const lines = res.headers.getSetCookie();
  if (lines.length === 0) throw new Error('missing set-cookie');
  for (const line of lines) {
    if (!/HttpOnly/i.test(line)) throw new Error(`HttpOnly missing: ${line}`);
    if (!/Secure/.test(line)) throw new Error(`Secure missing: ${line}`);
    if (!/SameSite=Lax/i.test(line)) throw new Error(`SameSite missing: ${line}`);
    if (!/Path=\//.test(line)) throw new Error(`Path missing: ${line}`);
  }
}

export const ip = (value: string) => ({ 'x-forwarded-for': value });
