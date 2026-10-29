import { createServerClient, parseCookieHeader } from '@supabase/ssr';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import { POST as logoutRoute } from '@/app/api/v1/auth/logout/route';
import { POST as refreshRoute } from '@/app/api/v1/auth/refresh/route';
import { setAuthDeps } from '@/server/auth/deps';
import { gate, serviceClient, type LocalDb } from './local';

/**
 * 真库：本机 GoTrue 的会话刷新和登出。admin.generateLink 只生成验证码，不发信
 * （本机 inbucket 未开，不出网）。verifyOtp 拿到会话后走 /auth/refresh 与 /auth/logout。
 * 旧 refresh 是当前 refresh 的父令牌时，GoTrue 重放当前会话，不另开一条链。
 * 登出（signOut 默认 global）之后 refresh 被拒。过期 access 由 setSession 自动刷新。
 * 不覆盖 OTP 限额。没有本机 URL 时 gate() 跳过。只删除本次创建的用户。
 */
const opened = gate();

type Body = { access_token?: string; code?: string } | null;

function raise(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

function jwtAlg(token: string): string {
  const header = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
    alg?: string;
  };
  return header.alg ?? '';
}

function withExpiredExp(token: string): string {
  const [header, body] = token.split('.');
  if (!header || !body) throw new Error('access token shape');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { exp?: number };
  payload.exp = Math.floor(Date.now() / 1000) - 120;
  return `${header}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.e30`;
}

function useSupabaseSessions(): () => void {
  const prev = process.env.AUTH_USE_SUPABASE_OTP;
  process.env.AUTH_USE_SUPABASE_OTP = 'true';
  setAuthDeps(null);
  return () => {
    if (prev === undefined) delete process.env.AUTH_USE_SUPABASE_OTP;
    else process.env.AUTH_USE_SUPABASE_OTP = prev;
    setAuthDeps(null);
  };
}

async function call(
  route: (req: Request, ctx: unknown) => Promise<Response>,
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
  const json = text ? (JSON.parse(text) as Body) : null;
  return { status: res.status, json, res };
}

const refresh = (body?: unknown, headers?: Record<string, string>) =>
  call(refreshRoute, '/api/v1/auth/refresh', body, headers);
const logout = (headers?: Record<string, string>) =>
  call(logoutRoute, '/api/v1/auth/logout', undefined, headers);

function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

async function refreshTokenFrom(db: LocalDb, cookie: string): Promise<string | null> {
  const client = createServerClient(db.url, db.anon, {
    cookies: {
      getAll() {
        return parseCookieHeader(cookie).map((c) => ({ name: c.name, value: c.value ?? '' }));
      },
      setAll() {},
    },
  });
  const { data, error } = await client.auth.getSession();
  if (error || !data.session?.refresh_token) return null;
  return data.session.refresh_token;
}

/** 不发邮件。magiclink 的 email_otp 用 type=email 校验后才有会话。 */
async function sessionFromLink(db: LocalDb, admin: SupabaseClient): Promise<{
  userId: string;
  session: Session;
}> {
  const email = `sess.${crypto.randomUUID()}@example.com`;
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  const userId = link.data.user?.id ?? '';
  const otp = link.data.properties?.email_otp;
  if (link.error || !userId || !otp) raise('generateLink', link.error?.code);
  const anon = createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const verified = await anon.auth.verifyOtp({ email, token: otp, type: 'email' });
  const session = verified.data.session;
  if (verified.error || !session?.access_token || !session.refresh_token) {
    await admin.auth.admin.deleteUser(userId);
    raise('verify', verified.error?.code);
  }
  return { userId, session };
}

describe('GoTrue 会话刷新与登出真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  afterEach(() => setAuthDeps(null));

  it('verify 后 /auth/refresh 换新 token，旧 refresh 不另开链，登出后 refresh 被拒', async () => {
    const admin = serviceClient(db);
    const restore = useSupabaseSessions();
    let userId = '';
    try {
      const openedSession = await sessionFromLink(db, admin);
      userId = openedSession.userId;
      const first = openedSession.session;
      expect(jwtAlg(first.access_token)).not.toBe('none');

      const rotated = await refresh({ refresh_token: first.refresh_token });
      expect(rotated.status).toBe(200);
      const access = rotated.json?.access_token ?? '';
      expect(access).not.toBe(first.access_token);
      expect(jwtAlg(access)).not.toBe('none');
      const cookie = cookieHeader(rotated.res);
      const nextRefresh = await refreshTokenFrom(db, cookie);
      expect(nextRefresh).toBeTruthy();
      expect(nextRefresh).not.toBe(first.refresh_token);
      const user = await createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.getUser(access);
      expect(user.error).toBeNull();
      expect(user.data.user?.id).toBe(userId);

      const replay = await refresh({ refresh_token: first.refresh_token });
      expect(replay.status).toBe(200);
      expect(await refreshTokenFrom(db, cookieHeader(replay.res))).toBe(nextRefresh);

      const out = await logout({ cookie });
      expect(out.status).toBe(204);
      const rejected = await refresh({ refresh_token: nextRefresh });
      expect(rejected.status).toBe(401);
      expect(rejected.json).toMatchObject({ code: 'UNAUTHORIZED' });
      expect((await refresh(undefined, { cookie })).status).toBe(401);
      expect((await refresh({ refresh_token: first.refresh_token })).status).toBe(401);
    } finally {
      restore();
      if (userId) {
        const removed = await admin.auth.admin.deleteUser(userId);
        if (removed.error) raise('deleteUser', removed.error.code);
      }
    }
  }, 30_000);

  it('过期 access token 经 setSession 自动刷新', async () => {
    const admin = serviceClient(db);
    let userId = '';
    try {
      const openedSession = await sessionFromLink(db, admin);
      userId = openedSession.userId;
      const first = openedSession.session;
      const anon = createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
      });
      const renewed = await anon.auth.setSession({
        access_token: withExpiredExp(first.access_token),
        refresh_token: first.refresh_token,
      });
      const session = renewed.data.session;
      expect(renewed.error).toBeNull();
      expect(session?.access_token).toBeTruthy();
      expect(session?.access_token).not.toBe(first.access_token);
      expect(session?.refresh_token).not.toBe(first.refresh_token);
      expect(jwtAlg(session?.access_token ?? '')).not.toBe('none');
      const user = await anon.auth.getUser(session?.access_token);
      expect(user.error).toBeNull();
      expect(user.data.user?.id).toBe(userId);
    } finally {
      if (userId) {
        const removed = await admin.auth.admin.deleteUser(userId);
        if (removed.error) raise('deleteUser', removed.error.code);
      }
    }
  }, 30_000);
});
