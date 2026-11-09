/**
 * T71-03：产品 /auth/otp → GoTrue 发信 → 本机 Mailpit 取 6 位码 → /auth/verify。
 * AUTH_USE_SUPABASE_OTP=true 后 setAuthDeps(null)，不替换 OtpPort / AuthStore / session。
 * 不调用 admin.generateLink。只给本次 t7103- 合成邮箱写 invite_whitelist。
 * 捕获服务只读 MAILPIT_URL，拒绝 55324。本项不启停栈。
 * CLI status -o env 在 wt/tmp-T71-03 执行，密钥只进进程。没有本机 URL 时 gate() 跳过。
 * 只删本次邮箱的日志、白名单、验证码信和用户。不打印验证码或邮件全文。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import { POST as logoutRoute } from '@/app/api/v1/auth/logout/route';
import { POST as otpRoute } from '@/app/api/v1/auth/otp/route';
import { POST as refreshRoute } from '@/app/api/v1/auth/refresh/route';
import { POST as verifyRoute } from '@/app/api/v1/auth/verify/route';
import { setAuthDeps } from '@/server/auth/deps';
import { gate, mailpitUrl, serviceClient, type LocalDb } from './local';

const opened = gate();
const MAILPIT = opened.db ? mailpitUrl(opened.db.url) : '';
const COOLDOWN_WAIT_MS = 61_000;

type Body = {
  code?: string;
  session?: { access_token?: string; expires_at?: number };
  is_new_user?: boolean;
  onboarded?: boolean;
  details?: { remaining_attempts?: number; reason?: string };
} | null;

type MailpitList = {
  messages?: Array<{ ID?: string; To?: Array<{ Address?: string }> }>;
};
type MailpitMsg = { ID?: string; HTML?: string; Text?: string };

function raise(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

function uniqueEmail(): string {
  return `t7103-${crypto.randomUUID()}@example.com`;
}

function uniqueIp(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return `203.0.${bytes[0] ?? 0}.${((bytes[1] ?? 1) % 254) + 1}`;
}

function jwtAlg(token: string): string {
  const raw = Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8');
  const header = JSON.parse(raw) as { alg?: string };
  return header.alg ?? '';
}

function useSupabaseOtp(): () => void {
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

const otp = (body: unknown, headers?: Record<string, string>) =>
  call(otpRoute, '/api/v1/auth/otp', body, headers);
const verify = (body: unknown, headers?: Record<string, string>) =>
  call(verifyRoute, '/api/v1/auth/verify', body, headers);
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

function assertCookieFlags(res: Response) {
  const lines = res.headers.getSetCookie();
  if (lines.length === 0) throw new Error('missing set-cookie');
  for (const line of lines) {
    if (!/HttpOnly/i.test(line)) throw new Error(`HttpOnly missing: ${line}`);
    if (!/Secure/.test(line)) throw new Error(`Secure missing: ${line}`);
    if (!/SameSite=Lax/i.test(line)) throw new Error(`SameSite missing: ${line}`);
    if (!/Path=\//.test(line)) throw new Error(`Path missing: ${line}`);
  }
}

async function termsOf(admin: SupabaseClient): Promise<string> {
  const row = await admin
    .from('public_config')
    .select('value')
    .eq('key', 'terms_version')
    .maybeSingle();
  const value = row.data?.value;
  if (row.error || typeof value !== 'string' || !value) raise('terms', row.error?.code);
  return value;
}

async function pingMailpit(): Promise<void> {
  const res = await fetch(`${MAILPIT}/api/v1/info`);
  if (!res.ok) throw new Error('mailpit unreachable');
}

function tokenFrom(html: string, text: string): string {
  const tagged = html.match(/你的验证码：<strong>(\d{6})<\/strong>/);
  if (tagged?.[1]) return tagged[1];
  const found = [...`${html}\n${text}`.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map((m) => m[1]);
  const unique = [...new Set(found)];
  if (unique.length !== 1 || !unique[0]) throw new Error('mail token missing');
  return unique[0];
}

async function mailsTo(email: string): Promise<string[]> {
  const listed = await fetch(`${MAILPIT}/api/v1/messages?limit=50`);
  if (!listed.ok) throw new Error('mailpit list');
  const body = (await listed.json()) as MailpitList;
  return (body.messages ?? [])
    .filter((row) => (row.To ?? []).some((to) => to.Address?.toLowerCase() === email))
    .map((row) => row.ID)
    .filter((id): id is string => Boolean(id));
}

async function dropMail(id: string): Promise<void> {
  const one = await fetch(`${MAILPIT}/api/v1/message/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (one.ok) return;
  const bulk = await fetch(`${MAILPIT}/api/v1/messages`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ IDs: [id] }),
  });
  if (!bulk.ok) raise('mailpit delete', String(bulk.status));
}

async function waitMail(email: string): Promise<{ id: string; code: string }> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const ids = await mailsTo(email);
    if (ids.length === 1 && ids[0]) {
      const msg = await fetch(`${MAILPIT}/api/v1/message/${encodeURIComponent(ids[0])}`);
      if (!msg.ok) throw new Error('mailpit message');
      const full = (await msg.json()) as MailpitMsg;
      return { id: ids[0], code: tokenFrom(full.HTML ?? '', full.Text ?? '') };
    }
    if (ids.length > 1) throw new Error('mailpit extra');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('mailpit timeout');
}

async function findUserId(admin: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page <= 10; page += 1) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (listed.error) raise('listUsers', listed.error.code);
    const hit = listed.data.users.find((user) => user.email === email);
    if (hit) return hit.id;
    if (listed.data.users.length < 200) return null;
  }
  return null;
}

async function removeEmail(admin: SupabaseClient, email: string, ip: string, userId: string) {
  for (const table of ['otp_send_log', 'otp_verify_attempt', 'invite_whitelist'] as const) {
    const result = await admin.from(table).delete().eq('email', email);
    if (result.error) raise(`cleanup ${table}`, result.error.code);
  }
  const rate = await admin.from('rate_limit_counter').delete().eq('key', `otp_verify_ip:${ip}`);
  if (rate.error) raise('cleanup rate', rate.error.code);
  const id = userId || (await findUserId(admin, email)) || '';
  if (id) {
    const removed = await admin.auth.admin.deleteUser(id);
    if (removed.error) raise('deleteUser', removed.error.code);
  }
  for (const mailId of await mailsTo(email)) await dropMail(mailId);
}

describe('产品 OTP 经本机捕获信箱闭环', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  afterEach(() => setAuthDeps(null));

  it('发码 204，错码无会话，正确码可 getUser，重放被拒，退出后再登录', async () => {
    const admin = serviceClient(db);
    const restore = useSupabaseOtp();
    const email = uniqueEmail();
    const ip = uniqueIp();
    const headers = { 'x-forwarded-for': ip };
    let userId = '';
    try {
      await pingMailpit();
      const terms = await termsOf(admin);
      const allowed = await admin.from('invite_whitelist').insert({ email });
      if (allowed.error) raise('whitelist', allowed.error.code);
      const prior = await admin
        .from('event')
        .select('id')
        .eq('name', 'login_code_send')
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (prior.error) raise('event high water', prior.error.code);
      const afterId = typeof prior.data?.id === 'number' ? prior.data.id : 0;

      const sent = await otp({ email, agreed_terms_version: terms }, headers);
      expect(sent.status).toBe(204);
      const mail = await waitMail(email);
      expect(mail.code).toMatch(/^\d{6}$/);
      const logs = await admin.from('otp_send_log').select('success').eq('email', email);
      if (logs.error) raise('send_log', logs.error.code);
      expect(logs.data?.filter((row) => row.success)).toHaveLength(1);
      const events = await admin
        .from('event')
        .select('id,props')
        .eq('name', 'login_code_send')
        .gt('id', afterId);
      if (events.error) raise('events', events.error.code);
      expect(events.data?.some((row) => (row.props as { result?: string }).result === 'sent')).toBe(
        true,
      );

      const wrongCode = mail.code === '000000' ? '111111' : '000000';
      const wrong = await verify({ email, code: wrongCode, agreed_terms_version: terms }, headers);
      expect(wrong.status).toBe(400);
      expect(wrong.json).toMatchObject({ code: 'OTP_INVALID' });
      expect(wrong.res.headers.getSetCookie()).toEqual([]);
      const missing = await admin.from('profile').select('id').eq('email', email);
      if (missing.error) raise('profile miss', missing.error.code);
      expect(missing.data).toEqual([]);

      const ok = await verify({ email, code: mail.code, agreed_terms_version: terms }, headers);
      expect(ok.status).toBe(200);
      expect(ok.json).toMatchObject({ is_new_user: true, onboarded: false });
      const access = ok.json?.session?.access_token ?? '';
      expect(access).toBeTruthy();
      expect(jwtAlg(access)).not.toBe('none');
      expect(ok.json?.session?.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
      assertCookieFlags(ok.res);
      const cookie = cookieHeader(ok.res);
      expect(cookie).toBeTruthy();
      const identified = await createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.getUser(access);
      expect(identified.error).toBeNull();
      expect(identified.data.user?.email).toBe(email);
      userId = identified.data.user?.id ?? '';
      expect(userId).toBeTruthy();
      const profile = await admin
        .from('profile')
        .select('id,email,status,onboarded,agreed_terms_version')
        .eq('email', email)
        .single();
      if (profile.error) raise('profile', profile.error.code);
      expect(profile.data).toMatchObject({
        id: userId,
        email,
        status: 'active',
        onboarded: false,
        agreed_terms_version: terms,
      });
      await dropMail(mail.id);

      const replay = await verify({ email, code: mail.code, agreed_terms_version: terms }, headers);
      expect(replay.status).toBe(400);
      expect(replay.json).toMatchObject({ code: 'OTP_EXPIRED', details: { reason: 'expired' } });
      expect(replay.res.headers.getSetCookie()).toEqual([]);

      const out = await logout({ cookie });
      expect(out.status).toBe(204);
      expect((await refresh(undefined, { cookie })).status).toBe(401);

      await new Promise((resolve) => setTimeout(resolve, COOLDOWN_WAIT_MS));
      const again = await otp({ email, agreed_terms_version: terms }, headers);
      expect(again.status).toBe(204);
      const second = await waitMail(email);
      const relogin = await verify(
        { email, code: second.code, agreed_terms_version: terms },
        headers,
      );
      expect(relogin.status).toBe(200);
      expect(relogin.json).toMatchObject({ is_new_user: false, onboarded: false });
      const nextAccess = relogin.json?.session?.access_token ?? '';
      expect(jwtAlg(nextAccess)).not.toBe('none');
      assertCookieFlags(relogin.res);
      const againUser = await createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).auth.getUser(nextAccess);
      expect(againUser.error).toBeNull();
      expect(againUser.data.user?.id).toBe(userId);
      await dropMail(second.id);
    } finally {
      restore();
      await removeEmail(admin, email, ip, userId);
    }
  }, 180_000);
});
