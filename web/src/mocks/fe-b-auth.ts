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

const space = (name: string, type: 'role' | 'reading', role_key: string | null) => ({
  id: crypto.randomUUID(),
  name,
  type,
  role_key,
  description: null,
  icon: null,
  is_system: type === 'reading',
  entry_count: 0,
  updated_at: new Date(st.clock()).toISOString(),
});
const session = () => ({
  access_token: 'mock-access',
  refresh_token: '', // 浏览器拿不到 refresh token（httpOnly cookie，裁定 C28）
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
    return HttpResponse.json({
      session: session(),
      is_new_user: isNew,
      onboarded: st.users.get(email)!.onboarded,
    });
  }),
  // 模拟 httpOnly cookie：登录后（currentEmail 非空）refresh 成功；logout 清 cookie 后 401
  http.post(p('/auth/refresh'), () =>
    st.currentEmail ? HttpResponse.json(session()) : err(401, 'UNAUTHORIZED'),
  ),
  http.post(p('/auth/logout'), () => {
    st.currentEmail = null;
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
    const spaces = [
      ...roles.map((r) => space(findRoleTemplate(r)!.name, 'role', r)),
      space('读书', 'reading', null),
    ];
    return HttpResponse.json(spaces);
  }),
];
