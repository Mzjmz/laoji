/**
 * FE-2 登录/引导的有状态 MSW handler，覆盖 handlers.ts 里的通用桩。
 * 使用：server.use(...authHandlers) / worker.use(...authHandlers)；FE-A 可在 handlers.ts 里前置合并（见需求清单）。
 * 全部是虚构邮箱与固定验证码，不含真实数据。
 *
 * 约定的测试邮箱（都在 mock 白名单内，除 outsider）：
 *   old@example.com      老用户（已完成引导）→ P04
 *   new@example.com      新用户 → P03
 *   disabled@example.com 账号停用 → 403 ACCOUNT_DISABLED（S37）
 *   sendfail@example.com 邮件发送失败 → 502 EMAIL_SEND_FAILED（S26）
 *   outsider@example.com 白名单外 → 403 NOT_INVITED（S25）
 * 正确验证码固定 MOCK_OTP；mockAuth.expire(email) 让当前码过期（S3）。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { MOCK_BASE, err } from './handlers';
import { API_MOCKING } from '@/lib/env';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { findRoleTemplate } from '@/lib/auth/role-templates';

export const MOCK_OTP = '123456';
const WHITELIST = new Set([
  'old@example.com',
  'new@example.com',
  'disabled@example.com',
  'sendfail@example.com',
  'demo@example.com',
]);
const COOLDOWN_MS = 60_000,
  DAILY_MAX = 10,
  MAX_FAIL = 5;
/** 开发 mock 的刷新凭据：cookie（30 天）+ localStorage。只在 API_MOCKING 时落 storage，单测不写。 */
const REFRESH_COOKIE = 'laoji_mock_refresh';
const REFRESH_KEY = 'laoji:mock:refresh';
const AUTH_KEY = 'laoji:mock:auth';
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;

function decodeCookie(v: string) {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

function writeRefreshEmail(email: string | null) {
  if (typeof document !== 'undefined') {
    document.cookie = email
      ? `${REFRESH_COOKIE}=${encodeURIComponent(email)}; Path=/; Max-Age=${REFRESH_MAX_AGE}; SameSite=Lax`
      : `${REFRESH_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  }
  if (!API_MOCKING || typeof localStorage === 'undefined') return;
  if (email) localStorage.setItem(REFRESH_KEY, email);
  else localStorage.removeItem(REFRESH_KEY);
}

function readRefreshEmail(header: string | null, cookies: Record<string, string>): string | null {
  const fromMsw = cookies[REFRESH_COOKIE];
  if (fromMsw) return decodeCookie(fromMsw);
  if (typeof document !== 'undefined') {
    const m = document.cookie.match(/(?:^|;\s*)laoji_mock_refresh=([^;]*)/);
    if (m?.[1]) return decodeCookie(m[1]);
  }
  if (header) {
    const m = header.match(/(?:^|;\s*)laoji_mock_refresh=([^;]*)/);
    if (m?.[1]) return decodeCookie(m[1]);
  }
  if (API_MOCKING && typeof localStorage !== 'undefined') return localStorage.getItem(REFRESH_KEY);
  return null;
}

function persistAuth() {
  writeRefreshEmail(st.currentEmail);
  if (!API_MOCKING || typeof localStorage === 'undefined') return;
  localStorage.setItem(AUTH_KEY, JSON.stringify({ users: [...st.users.entries()] }));
}

function clearAuthPersist() {
  writeRefreshEmail(null);
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTH_KEY);
  } catch {
    // 隐私模式
  }
}

interface OtpRow {
  failCount: number;
  invalidated: boolean;
  expired: boolean;
  verified: boolean;
}
const st = {
  clock: () => Date.now(),
  lastSend: new Map<string, number>(),
  dailySend: new Map<string, number>(),
  otp: new Map<string, OtpRow>(),
  users: new Map<string, { onboarded: boolean; roles: string[] }>([
    ['old@example.com', { onboarded: true, roles: ['dw'] }],
  ]),
  currentEmail: null as string | null,
};
export const mockAuth = {
  reset() {
    st.lastSend.clear();
    st.dailySend.clear();
    st.otp.clear();
    st.currentEmail = null;
    st.clock = () => Date.now();
    st.users = new Map([['old@example.com', { onboarded: true, roles: ['dw'] }]]);
    clearAuthPersist();
  },
  setClock(fn: () => number) {
    st.clock = fn;
  },
  expire(email: string) {
    const r = st.otp.get(email);
    if (r) r.expired = true;
  },
  setDailySent(email: string, n: number) {
    st.dailySend.set(email, n);
  },
  user: (email: string) => st.users.get(email),
};

const session = (accessToken = 'mock-access') => ({
  access_token: accessToken,
  expires_at: Math.floor(st.clock() / 1000) + 3600,
});
const p = (path: string) => MOCK_BASE + path;
type Body = Record<string, unknown>;

export const authHandlers: HttpHandler[] = [
  http.post(p('/auth/otp'), async ({ request }) => {
    const b = (await request.json()) as Body;
    const email = String(b.email ?? '')
      .trim()
      .toLowerCase();
    if (!b.agreed_terms_version) return err(400, 'TERMS_NOT_AGREED');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
      return err(400, 'VALIDATION_ERROR', { field: 'email' });
    // 顺序：格式 → 频控/冷却 → 白名单（PRD §2.1）
    const now = st.clock();
    const last = st.lastSend.get(email);
    if (last !== undefined && now - last < COOLDOWN_MS) {
      return err(
        429,
        'RATE_LIMITED',
        { scope: 'cooldown' },
        { 'Retry-After': String(Math.ceil((COOLDOWN_MS - (now - last)) / 1000)) },
      );
    }
    if ((st.dailySend.get(email) ?? 0) >= DAILY_MAX)
      return err(429, 'RATE_LIMITED', { scope: 'email_daily' }, { 'Retry-After': '3600' });
    st.lastSend.set(email, now);
    st.dailySend.set(email, (st.dailySend.get(email) ?? 0) + 1);
    if (!WHITELIST.has(email)) return err(403, 'NOT_INVITED');
    if (email === 'disabled@example.com') return err(403, 'ACCOUNT_DISABLED');
    if (email === 'sendfail@example.com') return err(502, 'EMAIL_SEND_FAILED');
    st.otp.set(email, { failCount: 0, invalidated: false, expired: false, verified: false }); // 新码使旧码失效
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(p('/auth/verify'), async ({ request }) => {
    const b = (await request.json()) as Body;
    const email = String(b.email ?? '')
      .trim()
      .toLowerCase();
    if (!b.agreed_terms_version) return err(400, 'TERMS_NOT_AGREED');
    const row = st.otp.get(email);
    if (!row) return err(400, 'OTP_INVALID', { remaining_attempts: MAX_FAIL }); // 白名单外/未发码同样 OTP_INVALID
    if (row.invalidated) return err(400, 'OTP_EXPIRED', { reason: 'invalidated' });
    if (row.expired || row.verified) return err(400, 'OTP_EXPIRED', { reason: 'expired' });
    if (b.code !== MOCK_OTP) {
      row.failCount += 1;
      if (row.failCount >= MAX_FAIL) {
        row.invalidated = true;
        return err(400, 'OTP_EXPIRED', { reason: 'invalidated' });
      }
      return err(400, 'OTP_INVALID', { remaining_attempts: MAX_FAIL - row.failCount });
    }
    row.verified = true;
    const isNew = !st.users.has(email);
    if (isNew) st.users.set(email, { onboarded: false, roles: [] });
    st.currentEmail = email;
    persistAuth();
    return HttpResponse.json({
      session: session(),
      is_new_user: isNew,
      onboarded: st.users.get(email)!.onboarded,
    });
  }),
  // 开发 mock：刷新凭据在 cookie / localStorage，整页重载后仍能换 access token。生产会话不走这里。
  // e2e 用 x-mock-scenario：access_expired 换新 access；refresh_unauthorized 直接 401。
  http.post(p('/auth/refresh'), ({ request, cookies }) => {
    const scenario = request.headers.get('x-mock-scenario');
    if (scenario === 'refresh_unauthorized') return err(401, 'UNAUTHORIZED');
    const email = st.currentEmail ?? readRefreshEmail(request.headers.get('cookie'), cookies);
    if (!email || !st.users.has(email)) return err(401, 'UNAUTHORIZED');
    st.currentEmail = email;
    persistAuth();
    const access = scenario === 'access_expired' ? 'mock-access-refreshed' : 'mock-access';
    return HttpResponse.json(session(access));
  }),
  http.post(p('/auth/logout'), () => {
    st.currentEmail = null;
    clearAuthPersist();
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(p('/me'), () => {
    const e = st.currentEmail;
    const u = e ? st.users.get(e) : undefined;
    if (!e || !u) return err(401, 'UNAUTHORIZED');
    return HttpResponse.json({
      id: 'mock-user',
      email: e,
      nickname: null,
      avatar_url: null,
      target_roles: u.roles,
      onboarded: u.onboarded,
      created_at: new Date(st.clock()).toISOString(),
    });
  }),
  http.post(p('/me/onboarding'), async ({ request }) => {
    const e = st.currentEmail;
    const u = e ? st.users.get(e) : undefined;
    if (!u) return err(401, 'UNAUTHORIZED');
    if (u.onboarded) return err(409, 'STATE_CONFLICT');
    const roles = ((await request.json()) as { roles: string[] }).roles ?? [];
    if (roles.some((r) => !findRoleTemplate(r)))
      return err(400, 'VALIDATION_ERROR', { field: 'roles' });
    u.onboarded = true;
    u.roles = roles;
    persistAuth();
    const spaces = mockKnowledge.provisionRoles(
      roles.map((r) => {
        const t = findRoleTemplate(r)!;
        return { key: t.key, name: t.name, categories: [...t.categories] };
      }),
    );
    return HttpResponse.json(spaces);
  }),
];

/** 整页重载后模块内存被清空：从 cookie / localStorage 恢复当前用户，供随后的 /me。 */
function restoreAuth() {
  if (API_MOCKING && typeof localStorage !== 'undefined') {
    const raw = localStorage.getItem(AUTH_KEY);
    if (raw) {
      try {
        const data = JSON.parse(raw) as {
          users?: [string, { onboarded: boolean; roles: string[] }][];
        };
        if (Array.isArray(data.users)) st.users = new Map(data.users);
      } catch {
        // 坏数据则保留种子用户
      }
    }
  }
  const email = readRefreshEmail(null, {});
  if (email && st.users.has(email)) st.currentEmail = email;
}
restoreAuth();
