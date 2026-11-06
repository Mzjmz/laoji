/**
 * FE-2 登录/引导的有状态 MSW handler，覆盖 handlers.ts 里的通用桩。
 * 使用：server.use(...authHandlers) / worker.use(...authHandlers)；FE-A 可在 handlers.ts 里前置合并（见需求清单）。
 * 全部是虚构邮箱与固定验证码，不含真实数据。
 *
 * 约定的测试邮箱（都在 mock 白名单内，除 outsider）：
 *   old@example.com      老用户（已完成引导）→ P04
 *   new@example.com      新用户 → P03
 *   disabled@example.com 账号停用 → 403 ACCOUNT_DISABLED（S37）。发码和校验都返回。
 *   sendfail@example.com 邮件发送失败 → 502 EMAIL_SEND_FAILED（S26）
 *   outsider@example.com 白名单外 → 403 NOT_INVITED（S25）
 * 正确验证码固定 MOCK_OTP；mockAuth.expire(email) 让当前码过期（S3）。
 * e2e：x-mock-now 覆盖本次发码时钟（毫秒）；x-mock-scenario=otp_expired 把当前码标成过期。
 * 同一来源 1 小时内第 21 次发码 RATE_LIMITED（scope=ip_hourly）。邮件失败不计数。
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
  MAX_FAIL = 5,
  IP_HOURLY_MAX = 20,
  IP_WINDOW_MS = 3_600_000;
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
/** 未设置的昵称和头像不放进对象，避免和「只有 onboarded、roles」的断言冲突。 */
type MockUser = {
  onboarded: boolean;
  roles: string[];
  nickname?: string;
  avatar_file_id?: string | null;
  avatar_url?: string | null;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** POST /me/avatar 发出、尚未 PATCH 绑定的签名 URL。整页刷新后只保留已绑定的那份。 */
const pendingAvatars = new Map<string, string>();
const seedUsers = (): Map<string, MockUser> =>
  new Map([['old@example.com', { onboarded: true, roles: ['dw'] }]]);
const st = {
  clock: () => Date.now(),
  lastSend: new Map<string, number>(),
  dailySend: new Map<string, number>(),
  /** 过了频控门的发码时刻。白名单外和停用也记；邮件失败不记。 */
  ipSends: [] as number[],
  otp: new Map<string, OtpRow>(),
  users: seedUsers(),
  currentEmail: null as string | null,
};
export const mockAuth = {
  reset() {
    st.lastSend.clear();
    st.dailySend.clear();
    st.ipSends = [];
    st.otp.clear();
    st.currentEmail = null;
    st.clock = () => Date.now();
    st.users = seedUsers();
    pendingAvatars.clear();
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

/** e2e 用 x-mock-now 把发码时钟拨到页面的假时间，避免真等 60 秒冷却。 */
function requestNow(request: Request): number {
  const raw = request.headers.get('x-mock-now');
  if (raw && /^\d+$/.test(raw)) return Number(raw);
  return st.clock();
}

/** 约定的停用账号。发码在频控之后返回；校验在读 OTP 之前返回。 */
function isDisabledAccount(email: string): boolean {
  return email === 'disabled@example.com';
}

/** 记一次已过频控门的发码。调用前先判断冷却、日限和小时限。 */
function recordSend(email: string, now: number) {
  st.lastSend.set(email, now);
  st.dailySend.set(email, (st.dailySend.get(email) ?? 0) + 1);
  st.ipSends = st.ipSends.filter((t) => now - t < IP_WINDOW_MS);
  st.ipSends.push(now);
}

const session = (accessToken = 'mock-access') => ({
  access_token: accessToken,
  expires_at: Math.floor(st.clock() / 1000) + 3600,
});
const p = (path: string) => MOCK_BASE + path;
type Body = Record<string, unknown>;

/** 与 server/kb/services/onboarding.ts 的 ROLE_KEYS 相同。 */
const ONBOARDING_ROLE_KEYS = ['bigdata', 'data_dev', 'dw'] as const;
type OnboardingReject = { field: string; reason: string };

/** 与 readJson 相同：空体 required，解析失败 invalid_json。 */
function readOnboardingJson(text: string): { body: unknown } | OnboardingReject {
  if (!text.trim()) return { field: 'body', reason: 'required' };
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { field: 'body', reason: 'invalid_json' };
  }
}

/**
 * 与 completeOnboarding 相同：先要求对象和数组，再按 roles[i] 校验枚举。
 * 合法值去重，保留第一次出现的顺序。校验失败不看是否已经引导。
 */
function parseOnboardingRoles(body: unknown): { roles: string[] } | OnboardingReject {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return { field: 'body', reason: 'must_be_object' };
  const raw = (body as { roles?: unknown }).roles;
  if (!Array.isArray(raw)) return { field: 'roles', reason: 'must_be_array' };
  const roles: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string' || !(ONBOARDING_ROLE_KEYS as readonly string[]).includes(item))
      return { field: `roles[${i}]`, reason: 'invalid_enum' };
    if (!roles.includes(item)) roles.push(item);
  }
  return { roles };
}

export const authHandlers: HttpHandler[] = [
  http.post(p('/auth/otp'), async ({ request }) => {
    const b = (await request.json()) as Body;
    const email = String(b.email ?? '')
      .trim()
      .toLowerCase();
    if (!b.agreed_terms_version) return err(400, 'TERMS_NOT_AGREED');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
      return err(400, 'VALIDATION_ERROR', { field: 'email' });
    // 顺序：格式 → 频控/冷却（邮箱日限、同 IP 小时）→ 白名单（PRD §2.1）。
    // 邮件失败不记入发送，便于立刻「重新获取」。白名单外和停用仍计数。
    const now = requestNow(request);
    const last = st.lastSend.get(email);
    // e2e 重登：x-mock-scenario=cooldown_elapsed 等同单测把时钟拨过 60 秒。平常请求仍计冷却。
    const cooldownElapsed = request.headers.get('x-mock-scenario') === 'cooldown_elapsed';
    if (!cooldownElapsed && last !== undefined && now - last < COOLDOWN_MS) {
      return err(
        429,
        'RATE_LIMITED',
        { scope: 'cooldown' },
        { 'Retry-After': String(Math.ceil((COOLDOWN_MS - (now - last)) / 1000)) },
      );
    }
    if ((st.dailySend.get(email) ?? 0) >= DAILY_MAX)
      return err(429, 'RATE_LIMITED', { scope: 'email_daily' }, { 'Retry-After': '3600' });
    const ipCount = st.ipSends.filter((t) => now - t < IP_WINDOW_MS).length;
    if (ipCount >= IP_HOURLY_MAX)
      return err(429, 'RATE_LIMITED', { scope: 'ip_hourly' }, { 'Retry-After': '3600' });
    if (!WHITELIST.has(email)) {
      recordSend(email, now);
      return err(403, 'NOT_INVITED');
    }
    if (isDisabledAccount(email)) {
      recordSend(email, now);
      return err(403, 'ACCOUNT_DISABLED');
    }
    if (email === 'sendfail@example.com') return err(502, 'EMAIL_SEND_FAILED');
    recordSend(email, now);
    st.otp.set(email, { failCount: 0, invalidated: false, expired: false, verified: false }); // 新码使旧码失效
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(p('/auth/verify'), async ({ request }) => {
    const b = (await request.json()) as Body;
    const email = String(b.email ?? '')
      .trim()
      .toLowerCase();
    if (!b.agreed_terms_version) return err(400, 'TERMS_NOT_AGREED');
    // 顺序同服务端 verifyOtp：协议版本 → verify_ip 频控 → 停用 → OTP。
    // 本 mock 的校验没有 verify_ip 计数（发码频控在 /auth/otp）。停用仍放在读 OTP 之前，
    // 未发码或码属于别的邮箱时返回 ACCOUNT_DISABLED，而不是 OTP_INVALID。
    if (isDisabledAccount(email)) return err(403, 'ACCOUNT_DISABLED');
    const row = st.otp.get(email);
    if (!row) return err(400, 'OTP_INVALID', { remaining_attempts: MAX_FAIL }); // 白名单外/未发码同样 OTP_INVALID
    // e2e 不真等 10 分钟：头 x-mock-scenario=otp_expired 走 reason=expired。
    if (request.headers.get('x-mock-scenario') === 'otp_expired') row.expired = true;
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
    const found = currentUser();
    if (!found) return err(401, 'UNAUTHORIZED');
    return HttpResponse.json(profileBody(found.email, found.user));
  }),
  // 设置页改昵称、绑头像。写入内存并在 API_MOCKING 时落入 localStorage，整页刷新后 GET /me 仍读得到。
  http.patch(p('/me'), async ({ request }) => {
    const found = currentUser();
    if (!found) return err(401, 'UNAUTHORIZED');
    const body = (await request.json().catch(() => null)) as {
      nickname?: unknown;
      avatar_file_id?: unknown;
    } | null;
    if (!body || (body.nickname === undefined && body.avatar_file_id === undefined))
      return err(400, 'VALIDATION_ERROR', { field: 'body', reason: 'empty_patch' });
    const { user } = found;
    if (body.nickname !== undefined) {
      if (typeof body.nickname !== 'string')
        return err(400, 'VALIDATION_ERROR', { field: 'nickname', reason: 'must_be_string' });
      const nickname = body.nickname.trim();
      const len = [...nickname].length;
      if (len < 1)
        return err(400, 'VALIDATION_ERROR', { field: 'nickname', reason: 'min_length_1' });
      if (len > 20)
        return err(400, 'VALIDATION_ERROR', {
          resource: 'profile',
          field: 'nickname',
          reason: 'max_length_20',
        });
      user.nickname = nickname;
    }
    if (body.avatar_file_id !== undefined) {
      if (body.avatar_file_id === null) {
        user.avatar_file_id = null;
        user.avatar_url = null;
      } else if (typeof body.avatar_file_id !== 'string' || !UUID_RE.test(body.avatar_file_id)) {
        return err(400, 'VALIDATION_ERROR', { field: 'avatar_file_id', reason: 'must_be_uuid' });
      } else {
        const url = pendingAvatars.get(body.avatar_file_id);
        if (!url && user.avatar_file_id !== body.avatar_file_id) return err(404, 'NOT_FOUND');
        if (url) {
          user.avatar_file_id = body.avatar_file_id;
          user.avatar_url = url;
          pendingAvatars.delete(body.avatar_file_id);
        }
      }
    }
    persistAuth();
    return HttpResponse.json(profileBody(found.email, user));
  }),
  http.post(p('/me/avatar'), async ({ request }) => {
    const found = currentUser();
    if (!found) return err(401, 'UNAUTHORIZED');
    let file: unknown;
    try {
      file = (await request.formData()).get('file');
    } catch {
      file = null;
    }
    if (!(file instanceof File))
      return err(400, 'VALIDATION_ERROR', { field: 'file', reason: 'required' });
    const id = crypto.randomUUID();
    const avatarUrl = `https://cdn.example.test/avatars/${id}.png`;
    pendingAvatars.set(id, avatarUrl);
    return HttpResponse.json({ avatar_file_id: id, avatar_url: avatarUrl });
  }),
  http.post(p('/me/onboarding'), async ({ request }) => {
    const e = st.currentEmail;
    const u = e ? st.users.get(e) : undefined;
    if (!u) return err(401, 'UNAUTHORIZED');
    const json = readOnboardingJson(await request.text());
    if ('field' in json)
      return err(400, 'VALIDATION_ERROR', { field: json.field, reason: json.reason });
    const parsed = parseOnboardingRoles(json.body);
    if ('field' in parsed)
      return err(400, 'VALIDATION_ERROR', { field: parsed.field, reason: parsed.reason });
    // 校验通过后才判重复。已引导时不重建空间。
    if (u.onboarded) return err(409, 'STATE_CONFLICT', { reason: 'already_onboarded' });
    u.onboarded = true;
    u.roles = parsed.roles;
    persistAuth();
    const spaces = mockKnowledge.provisionRoles(
      parsed.roles.map((r) => {
        const t = findRoleTemplate(r)!;
        return { key: t.key, name: t.name, categories: [...t.categories] };
      }),
    );
    return HttpResponse.json(spaces);
  }),
];

function currentUser(): { email: string; user: MockUser } | null {
  const email = st.currentEmail;
  const user = email ? st.users.get(email) : undefined;
  if (!email || !user) return null;
  return { email, user };
}

function profileBody(email: string, user: MockUser) {
  return {
    id: 'mock-user',
    email,
    nickname: user.nickname ?? null,
    avatar_file_id: user.avatar_file_id ?? null,
    avatar_url: user.avatar_url ?? null,
    target_roles: user.roles,
    onboarded: user.onboarded,
    created_at: new Date(st.clock()).toISOString(),
  };
}

/** 整页重载后模块内存被清空：从 cookie / localStorage 恢复当前用户，供随后的 /me。 */
function restoreAuth() {
  if (API_MOCKING && typeof localStorage !== 'undefined') {
    const raw = localStorage.getItem(AUTH_KEY);
    if (raw) {
      try {
        const data = JSON.parse(raw) as { users?: [string, MockUser][] };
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
