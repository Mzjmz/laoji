import { afterEach, describe, expect, it } from 'vitest';
import { GET as meRoute } from '@/app/api/v1/me/route';
import { setAuthDeps } from '@/server/auth/deps';
import { createMemoryStore } from '@/server/auth/memory';
import { ACCESS_TTL_SEC } from '@/server/auth/policy';
import { createSessionPort } from '@/server/auth/session';
import { createSupabaseOtp } from '@/server/auth/supabase-otp';
import type { AuthDeps } from '@/server/auth/types';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { cookieHeader, logout, otp, refresh, TERMS, verify } from './harness';

const EMAIL = 'old@example.com';
const USER_ID = '33333333-3333-3333-3333-333333333333';
const SUPABASE_ENV = {
  APP_ENV: 'dev',
  AUTH_USE_SUPABASE_OTP: 'true',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
};

interface Issued {
  refresh: string;
  access: string;
  exp: number;
  consumed: boolean;
  revoked: boolean;
}

function gotrueJwt(exp: number): string {
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
    sub: USER_ID,
    email: EMAIL,
    role: 'authenticated',
    exp,
    iat: exp - ACCESS_TTL_SEC,
  })}.e30`;
}

function jwtAlg(token: string): string {
  const header = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as {
    alg?: string;
  };
  return header.alg ?? '';
}

/** 假 GoTrue：轮换 refresh、过期 access、global signOut 吊销。 */
function createFakeGotrue(clock: { now: () => Date }) {
  const issued: Issued[] = [];
  const signOutScopes: Array<string | undefined> = [];
  let held: Issued | null = null;

  const expOf = () => {
    const fromClock = Math.floor(clock.now().getTime() / 1000) + ACCESS_TTL_SEC;
    const fromReal = Math.floor(Date.now() / 1000) + ACCESS_TTL_SEC;
    return Math.max(fromClock, fromReal);
  };

  const issue = (): Issued => {
    const exp = expOf();
    const row: Issued = {
      refresh: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
      access: gotrueJwt(exp),
      exp,
      consumed: false,
      revoked: false,
    };
    issued.push(row);
    return row;
  };

  const sessionOf = (row: Issued) => ({
    access_token: row.access,
    refresh_token: row.refresh,
    expires_at: row.exp,
    user: { id: USER_ID, email: EMAIL },
  });

  const userIdFor = async (token: string) => {
    const row = issued.find((item) => item.access === token);
    if (!row || clock.now().getTime() / 1000 >= row.exp) return null;
    return USER_ID;
  };

  const client = {
    auth: {
      async signInWithOtp() {
        return { error: null };
      },
      async verifyOtp() {
        const row = issue();
        return { data: { user: { id: USER_ID }, session: sessionOf(row) }, error: null };
      },
      async refreshSession(current: { refresh_token: string }) {
        const row = issued.find((item) => item.refresh === current.refresh_token);
        if (!row || row.consumed || row.revoked) {
          return { data: { session: null, user: null }, error: { message: 'invalid_grant' } };
        }
        row.consumed = true;
        const next = issue();
        return {
          data: { session: sessionOf(next), user: { id: USER_ID, email: EMAIL } },
          error: null,
        };
      },
      async setSession(current: { access_token: string; refresh_token: string }) {
        const row = issued.find((item) => item.refresh === current.refresh_token);
        if (!row || row.revoked) return { error: { message: 'invalid' } };
        held = row;
        return { error: null };
      },
      async signOut(options?: { scope?: 'global' | 'local' | 'others' }) {
        signOutScopes.push(options?.scope);
        if (options?.scope !== 'local' && held) for (const row of issued) row.revoked = true;
        held = null;
        return { error: null };
      },
    },
    issued,
    signOutScopes,
    userIdFor,
  };
  return client;
}

async function getMe(token: string) {
  const res = await meRoute(
    new Request('http://local/api/v1/me', { headers: { authorization: `Bearer ${token}` } }),
    undefined,
  );
  const text = await res.text();
  const json = text ? (JSON.parse(text) as { id?: string; code?: string }) : null;
  return { status: res.status, json };
}

describe('Supabase GoTrue 刷新', () => {
  afterEach(() => {
    setAuthDeps(null);
    setDeps(null);
  });

  it('verify → /me → 时钟 +1h → refresh → /me 200，新 token 来自 GoTrue 且不是 alg=none；旧 refresh 与登出后再刷新都是 401', async () => {
    let nowMs = Date.now();
    const clock = { now: () => new Date(nowMs) };
    const fake = createFakeGotrue(clock);
    const repo = new MemoryRepo();
    repo.profiles.set(USER_ID, {
      id: USER_ID,
      email: EMAIL,
      nickname: null,
      avatar_url: null,
      avatar_file_id: null,
      target_roles: [],
      onboarded: true,
      status: 'active',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    setDeps({
      repo,
      clock,
      embedder: new MockEmbedder(),
      llm: new MockLlm(),
      tokens: { verify: (token) => fake.userIdFor(token) },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
    const deps: AuthDeps = {
      store: createMemoryStore({
        whitelist: [EMAIL],
        termsVersion: TERMS,
        profiles: [
          {
            id: USER_ID,
            email: EMAIL,
            status: 'active',
            onboarded: true,
            agreedTermsVersion: TERMS,
            agreedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      otp: createSupabaseOtp(fake),
      sessions: createSessionPort({ clock, env: SUPABASE_ENV, gotrue: fake }),
      clock,
      events: null,
    };
    setAuthDeps(deps);
    expect((await otp({ email: EMAIL, agreed_terms_version: TERMS })).status).toBe(204);
    const logged = await verify({
      email: EMAIL,
      code: '123456',
      agreed_terms_version: TERMS,
    });
    expect(logged.status).toBe(200);
    const firstAccess = (logged.json?.session as { access_token: string }).access_token;
    expect(firstAccess).toBe(fake.issued[0]?.access);
    expect(jwtAlg(firstAccess)).not.toBe('none');
    const me = await getMe(firstAccess);
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ id: USER_ID });
    nowMs += ACCESS_TTL_SEC * 1000;
    expect((await getMe(firstAccess)).status).toBe(401);
    const next = await refresh(undefined, { cookie: cookieHeader(logged.res) });
    expect(next.status).toBe(200);
    const renewed = (next.json as { access_token: string }).access_token;
    expect(renewed).toBe(fake.issued[1]?.access);
    expect(renewed).not.toBe(firstAccess);
    expect(jwtAlg(renewed)).not.toBe('none');
    expect((await getMe(renewed)).status).toBe(200);
    const firstRefresh = fake.issued[0]?.refresh ?? '';
    const reused = await refresh(
      { refresh_token: firstRefresh },
      { cookie: cookieHeader(next.res) },
    );
    expect(reused.status).toBe(401);
    expect(reused.json).toMatchObject({ code: 'UNAUTHORIZED' });
    const out = await logout({ cookie: cookieHeader(next.res) });
    expect(out.status).toBe(204);
    expect(fake.signOutScopes).toEqual([undefined]);
    const after = await refresh(undefined, { cookie: cookieHeader(next.res) });
    expect(after.status).toBe(401);
    expect(after.json).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('生产环境 issue() 抛 INTERNAL_ERROR', () => {
    const port = createSessionPort({
      clock: { now: () => new Date() },
      env: { ...SUPABASE_ENV, VERCEL_ENV: 'production', APP_ENV: 'dev' },
    });
    expect(() => port.issue({ userId: USER_ID, email: EMAIL })).toThrowError(
      expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }),
    );
  });
});
