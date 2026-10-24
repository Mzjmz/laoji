import 'server-only';
import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';
import type { CookieOptions } from '@supabase/ssr';
import { HttpError } from '@/server/http/respond';
import type { Clock } from '@/server/kb/clock';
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

/**
 * 用 @supabase/ssr 的 cookie 适配器读写会话。
 * fetch 不转发给外网：只在本进程应答 GoTrue 的 /user 与 /logout，
 * 让 setSession / signOut 能把 httpOnly cookie 写进响应。
 * access 1 小时，refresh 30 天（不活动则过期，刷新后续期）。
 */
export function createSessionPort(opts: { clock: Clock; env?: Env }): SessionPort {
  const env = opts.env ?? process.env;
  const url = env.SUPABASE_URL || FALLBACK_URL;
  const key = env.SUPABASE_ANON_KEY || FALLBACK_KEY;
  const rows = new Map<string, RefreshRow>();

  const accessExp = () => {
    const fromClock = Math.floor(opts.clock.now().getTime() / 1000) + ACCESS_TTL_SEC;
    // auth-js 用机器时间看 exp；业务时钟落后时仍保证 cookie 写得进去。
    const fromReal = Math.floor(Date.now() / 1000) + ACCESS_TTL_SEC;
    return Math.max(fromClock, fromReal);
  };

  const remember = (session: SessionBundle) => {
    rows.set(session.refreshToken, {
      userId: session.userId,
      email: session.email,
      expiresAtMs: opts.clock.now().getTime() + REFRESH_TTL_MS,
    });
  };

  const issue = (user: { userId: string; email: string }): SessionBundle => {
    const expiresAt = accessExp();
    const session: SessionBundle = {
      userId: user.userId,
      email: user.email,
      accessToken: mintAccess(user.userId, user.email, expiresAt),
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

  const readRefresh = async (req: Request): Promise<string | null> => {
    const client = authClient(url, key, req, collector());
    const { data, error } = await client.auth.getSession();
    if (error || !data.session) return null;
    return data.session.refresh_token ?? null;
  };

  return {
    issue,
    adopt(session) {
      remember(session);
      return session;
    },
    write,
    async refresh(req, refreshTokenFromBody) {
      const token = refreshTokenFromBody || (await readRefresh(req));
      if (!token) return null;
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
      const token = await readRefresh(req);
      if (token) rows.delete(token);
      const jar = collector();
      const client = authClient(url, key, req, jar);
      await client.auth.signOut({ scope: 'local' });
      return jar.done();
    },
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

function mintAccess(userId: string, email: string, exp: number): string {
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
