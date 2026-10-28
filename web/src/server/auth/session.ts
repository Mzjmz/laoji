import 'server-only';
import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';
import type { CookieOptions } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { HttpError } from '@/server/http/respond';
import type { Clock } from '@/server/kb/clock';
import { isProductionEnv, selectOtpKind } from './deps';
import { ACCESS_TTL_SEC, MSG, REFRESH_TTL_MS } from './policy';
import type { SessionBundle, SessionPort, Written } from './types';

type Env = Record<string, string | undefined>;

const FALLBACK_URL = 'http://127.0.0.1:54321';
const FALLBACK_KEY = 'local-anon-key';

interface RefreshRow {
  userId: string;
  email: string;
  expiresAtMs: number;
}

interface GoTrueUser {
  id: string;
  email?: string | null;
}

interface GoTrueSession {
  access_token: string;
  refresh_token: string;
  expires_at?: number | null;
  user?: GoTrueUser | null;
}

/** 不走 localAuthFetch 的 anon 客户端。测试可注入同一形状。 */
export interface GoTrueSessionClient {
  auth: {
    refreshSession(currentSession: { refresh_token: string }): Promise<{
      data: { session: GoTrueSession | null; user: GoTrueUser | null };
      error: { message: string } | null;
    }>;
    setSession(currentSession: {
      access_token: string;
      refresh_token: string;
    }): Promise<{ error: { message: string } | null }>;
    signOut(options?: { scope?: 'global' | 'local' | 'others' }): Promise<{
      error: { message: string } | null;
    }>;
  };
}

/**
 * cookie 会话。mock 的 fetch 停在本进程。selectOtpKind=supabase 时刷新和登出
 * 用单独的 anon 客户端打 GoTrue，不读写本进程 refresh 表。生产不自签 access token。
 */
export function createSessionPort(opts: {
  clock: Clock;
  env?: Env;
  gotrue?: GoTrueSessionClient;
}): SessionPort {
  const env = opts.env ?? process.env;
  const url = env.SUPABASE_URL || FALLBACK_URL;
  const key = env.SUPABASE_ANON_KEY || FALLBACK_KEY;
  const supabaseMode = supabaseSessions(env);
  const rows = new Map<string, RefreshRow>();

  const accessExp = () => {
    const fromClock = Math.floor(opts.clock.now().getTime() / 1000) + ACCESS_TTL_SEC;
    // auth-js 用机器时间看 exp；业务时钟落后时仍保证 cookie 写得进去。
    const fromReal = Math.floor(Date.now() / 1000) + ACCESS_TTL_SEC;
    return Math.max(fromClock, fromReal);
  };

  const remember = (session: SessionBundle) => {
    if (supabaseMode) return;
    rows.set(session.refreshToken, {
      userId: session.userId,
      email: session.email,
      expiresAtMs: opts.clock.now().getTime() + REFRESH_TTL_MS,
    });
  };

  const openGotrue = (): GoTrueSessionClient => {
    if (opts.gotrue) return opts.gotrue;
    const supabaseUrl = env.SUPABASE_URL;
    const anonKey = env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) throw new HttpError('INTERNAL_ERROR', MSG.unavailable);
    return createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  };

  const issue = (user: { userId: string; email: string }): SessionBundle => {
    refuseSelfMint(env);
    const expiresAt = accessExp();
    const session: SessionBundle = {
      userId: user.userId,
      email: user.email,
      accessToken: mintAccess(env, user.userId, user.email, expiresAt),
      refreshToken: randomToken(),
      expiresAt,
    };
    remember(session);
    return session;
  };

  const write = async (req: Request, session: SessionBundle): Promise<Written> => {
    const jar = collector();
    const client = authClient(url, key, req, jar);
    const { error } = await client.auth.setSession({
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
    });
    if (error || jar.cookies.length === 0) throw new HttpError('INTERNAL_ERROR', MSG.unavailable);
    return jar.done();
  };

  const readCookieSession = async (
    req: Request,
  ): Promise<{ accessToken: string; refreshToken: string } | null> => {
    const client = authClient(url, key, req, collector());
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.refresh_token) return null;
    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
    };
  };

  const refreshOnGotrue = async (
    req: Request,
    token: string,
  ): Promise<{ session: SessionBundle; written: Written } | null> => {
    const { data, error } = await openGotrue().auth.refreshSession({ refresh_token: token });
    if (error || !data.session) return null;
    const session = bundleFromGotrue(data.session, data.user, opts.clock);
    if (!session) return null;
    return { session, written: await write(req, session) };
  };

  const logoutOnGotrue = async (req: Request): Promise<Written> => {
    const current = await readCookieSession(req);
    if (current?.refreshToken) {
      const client = openGotrue();
      if (current.accessToken) {
        await client.auth.setSession({
          access_token: current.accessToken,
          refresh_token: current.refreshToken,
        });
      }
      // 默认 global，吊销 refresh token。后面的 scope local 只清 cookie。
      await client.auth.signOut();
    }
    return clearLocalCookies(req);
  };

  const clearLocalCookies = async (req: Request): Promise<Written> => {
    const jar = collector();
    const client = authClient(url, key, req, jar);
    await client.auth.signOut({ scope: 'local' });
    return jar.done();
  };

  return {
    issue,
    adopt(session) {
      remember(session);
      return session;
    },
    write,
    async refresh(req, refreshTokenFromBody) {
      const token = refreshTokenFromBody || (await readCookieSession(req))?.refreshToken;
      if (!token) return null;
      if (supabaseMode) return refreshOnGotrue(req, token);
      const row = rows.get(token);
      if (!row || opts.clock.now().getTime() >= row.expiresAtMs) {
        rows.delete(token);
        return null;
      }
      rows.delete(token);
      const session = issue({ userId: row.userId, email: row.email });
      return { session, written: await write(req, session) };
    },
    async logout(req) {
      if (supabaseMode) return logoutOnGotrue(req);
      const token = (await readCookieSession(req))?.refreshToken;
      if (token) rows.delete(token);
      return clearLocalCookies(req);
    },
  };
}

/** 与 selectOtpKind === 'supabase' 相同。生产缺配置时 selectOtpKind 抛错，不当成 supabase。 */
function supabaseSessions(env: Env): boolean {
  try {
    return selectOtpKind(env) === 'supabase';
  } catch (err) {
    if (err instanceof HttpError) return false;
    throw err;
  }
}

function refuseSelfMint(env: Env): void {
  if (!isProductionEnv(env)) return;
  throw new HttpError('INTERNAL_ERROR', MSG.unavailable);
}

function bundleFromGotrue(
  session: GoTrueSession,
  user: GoTrueUser | null,
  clock: Clock,
): SessionBundle | null {
  if (!session.access_token || !session.refresh_token) return null;
  const parsed = userFromAuthHeader(`Bearer ${session.access_token}`);
  const userId = session.user?.id || user?.id || parsed?.id;
  const email = session.user?.email || user?.email || parsed?.email;
  if (!userId || !email) return null;
  const expiresAt =
    typeof session.expires_at === 'number'
      ? session.expires_at
      : Math.floor(clock.now().getTime() / 1000) + ACCESS_TTL_SEC;
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt,
    userId,
    email,
  };
}

function collector(): {
  cookies: string[];
  headers: Record<string, string>;
  done: () => Written;
} & {
  push(name: string, value: string, options: CookieOptions): void;
  putHeader(name: string, value: string): void;
} {
  const cookies: string[] = [];
  const headers: Record<string, string> = {};
  return {
    cookies,
    headers,
    push(name, value, options) {
      const maxAge = typeof options.maxAge === 'number' ? options.maxAge : undefined;
      cookies.push(
        serializeCookieHeader(name, value, {
          path: '/',
          sameSite: 'lax',
          httpOnly: true,
          secure: true,
          ...(maxAge !== undefined ? { maxAge } : {}),
        }),
      );
    },
    putHeader(name, value) {
      headers[name] = value;
    },
    done: () => ({ cookies: [...cookies], headers: { ...headers } }),
  };
}

function authClient(url: string, key: string, req: Request, jar: ReturnType<typeof collector>) {
  return createServerClient(url, key, {
    cookieOptions: { httpOnly: true, secure: true, sameSite: 'lax', path: '/' },
    global: { fetch: localAuthFetch },
    cookies: {
      getAll() {
        return parseCookieHeader(req.headers.get('cookie') ?? '').map((c) => ({
          name: c.name,
          value: c.value ?? '',
        }));
      },
      setAll(batch, headers) {
        for (const c of batch) jar.push(c.name, c.value, c.options);
        for (const [name, value] of Object.entries(headers)) jar.putHeader(name, value);
      },
    },
  });
}

/** 只解码本进程签发的 JWT，供 setSession 写入 cookie。失败回 401，不向外发请求。 */
function localAuthFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/auth/v1/user')) {
    const user = userFromAuthHeader(header(init, 'authorization'));
    if (!user) return Promise.resolve(new Response('{}', { status: 401 }));
    return Promise.resolve(Response.json(user));
  }
  return Promise.resolve(Response.json({ message: 'no upstream' }, { status: 401 }));
}

function header(init: RequestInit | undefined, name: string): string | null {
  const h = init?.headers;
  if (!h) return null;
  if (h instanceof Headers) return h.get(name);
  if (Array.isArray(h)) {
    const found = h.find(([k]) => k.toLowerCase() === name);
    return found ? String(found[1]) : null;
  }
  const rec = h as Record<string, string>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  return key ? rec[key] : null;
}

function userFromAuthHeader(
  auth: string | null,
): { id: string; email: string; aud: string; role: string } | null {
  const token = auth?.replace(/^Bearer\s+/i, '') ?? '';
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown;
    if (typeof payload !== 'object' || payload === null) return null;
    const sub = (payload as { sub?: unknown }).sub;
    const email = (payload as { email?: unknown }).email;
    if (typeof sub !== 'string' || typeof email !== 'string') return null;
    return { id: sub, aud: 'authenticated', role: 'authenticated', email };
  } catch {
    return null;
  }
}

function mintAccess(env: Env, userId: string, email: string, exp: number): string {
  refuseSelfMint(env);
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  // 签名段必须满足 auth-js 的 base64url 长度（2、3 或 4 的倍数），否则 setSession 拒绝写入 cookie。
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({
    sub: userId,
    email,
    role: 'authenticated',
    exp,
    iat: exp - ACCESS_TTL_SEC,
  })}.e30`;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
