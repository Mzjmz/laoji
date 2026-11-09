import { HttpError } from '@/server/http/respond';
import { shanghaiDate } from '@/server/kb/clock';
import { emitServerEvent } from '@/server/kb/services/events';
import {
  COOLDOWN_MS,
  IP_WINDOW_MS,
  MAX_FAIL,
  MSG,
  OTP_TTL_MS,
  VERIFY_IP_LIMIT,
  codeWrong,
  normalizeCode,
  normalizeEmail,
  rateLimited,
  readTerms,
  secondsRemaining,
  secondsUntilShanghaiMidnight,
} from './policy';
import { logTrialInviteHint } from './trial-hint';
import type { AuthDeps, SendLog, SessionBundle } from './types';

const SH_OFFSET_MS = 8 * 3600 * 1000;

function dayStartIso(now: Date): string {
  const date = shanghaiDate(now);
  return new Date(Date.parse(`${date}T00:00:00Z`) - SH_OFFSET_MS).toISOString();
}

function latestSend(rows: SendLog[]): SendLog | null {
  if (rows.length === 0) return null;
  return rows.reduce((a, b) => (a.createdAt > b.createdAt ? a : b));
}

type LoginCodeResult = 'sent' | 'whitelist' | 'rate' | 'send_fail';

function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1) : '';
}

/** result 只取附录 D 的四个值。email_domain 只在白名单拒绝时带上，不记本地部分。 */
async function emitLoginCode(
  deps: AuthDeps,
  result: LoginCodeResult,
  email: string,
): Promise<void> {
  if (!deps.events) return;
  const props: Record<string, unknown> = { result };
  if (result === 'whitelist') {
    const domain = emailDomain(email);
    if (domain) props.email_domain = domain;
  }
  await emitServerEvent(deps.events, null, 'login_code_send', props);
}

/**
 * 发码顺序：格式 → 协议版本 → 频控/冷却 → 白名单。
 * 过了频控门的未邀请请求也写入 otp_send_log（success=false），下次一并计数。
 * 邮件失败不落日志，便于「重新获取」；也不作废旧码。
 */
export async function sendOtp(
  deps: AuthDeps,
  raw: { email: unknown; terms: unknown; ip: string | null },
): Promise<void> {
  const email = normalizeEmail(raw.email);
  const terms = readTerms(raw.terms);
  const now = deps.clock.now();
  const at = now.toISOString();
  if ((await deps.store.termsVersion()) !== terms) {
    throw new HttpError('TERMS_NOT_AGREED', MSG.terms);
  }

  const emailCap = await deps.store.quota('otp_email_daily');
  const ipCap = await deps.store.quota('otp_ip_hourly');
  const recent = await deps.store.sendsByEmail(
    email,
    new Date(now.getTime() - COOLDOWN_MS).toISOString(),
  );
  const last = latestSend(recent);
  if (last) {
    const elapsed = now.getTime() - Date.parse(last.createdAt);
    if (elapsed < COOLDOWN_MS) {
      const deadline = Date.parse(last.createdAt) + COOLDOWN_MS;
      await emitLoginCode(deps, 'rate', email);
      throw rateLimited('cooldown', secondsRemaining(deadline, now.getTime()));
    }
  }
  const today = await deps.store.sendsByEmail(email, dayStartIso(now));
  if (today.length >= emailCap) {
    await emitLoginCode(deps, 'rate', email);
    throw rateLimited('email_daily', secondsUntilShanghaiMidnight(now));
  }
  const ipSince = new Date(now.getTime() - IP_WINDOW_MS).toISOString();
  const ipRows = await deps.store.sendsByIp(raw.ip, ipSince);
  if (ipRows.length >= ipCap) {
    const oldest = ipRows.reduce(
      (m, r) => Math.min(m, Date.parse(r.createdAt)),
      Number.POSITIVE_INFINITY,
    );
    await emitLoginCode(deps, 'rate', email);
    throw rateLimited('ip_hourly', secondsRemaining(oldest + IP_WINDOW_MS, now.getTime()));
  }

  const log = (success: boolean) =>
    deps.store.addSendLog({ email, ip: raw.ip, success, createdAt: at });

  if (!(await deps.store.whitelisted(email))) {
    await log(false);
    await emitLoginCode(deps, 'whitelist', email);
    logTrialInviteHint();
    throw new HttpError('NOT_INVITED', MSG.notInvited);
  }
  const profile = await deps.store.profileByEmail(email);
  // 停用账号不在 login_code_send 的 result 枚举里，不上报。
  if (profile?.status === 'disabled') {
    await log(false);
    throw new HttpError('ACCOUNT_DISABLED', MSG.disabled);
  }

  try {
    await deps.otp.issue(email);
  } catch (err) {
    await emitLoginCode(deps, 'send_fail', email);
    if (err instanceof HttpError) throw err;
    throw new HttpError('EMAIL_SEND_FAILED', MSG.sendFailed);
  }

  await deps.store.invalidateOpen(email, at);
  await deps.store.addAttempt(email, at);
  await log(true);
  await emitLoginCode(deps, 'sent', email);
}

export async function verifyOtp(
  deps: AuthDeps,
  raw: { email: unknown; code: unknown; terms: unknown; ip: string | null },
): Promise<{ session: SessionBundle; isNewUser: boolean; onboarded: boolean }> {
  const email = normalizeEmail(raw.email);
  const code = normalizeCode(raw.code);
  const terms = readTerms(raw.terms);
  const now = deps.clock.now();
  const at = now.toISOString();
  if ((await deps.store.termsVersion()) !== terms) {
    throw new HttpError('TERMS_NOT_AGREED', MSG.terms);
  }

  // 内存店在 verifyHits 里数滑动窗口。Supabase 店同一次调用走 rate_limit_hit 固定 1 小时。
  const ipKey = raw.ip ?? 'unknown';
  const sinceMs = now.getTime() - IP_WINDOW_MS;
  const hits = await deps.store.verifyHits(ipKey, sinceMs);
  if (hits.count >= VERIFY_IP_LIMIT) {
    const oldest = hits.oldestMs ?? now.getTime();
    throw rateLimited('verify_ip', secondsRemaining(oldest + IP_WINDOW_MS, now.getTime()));
  }
  await deps.store.addVerifyHit(ipKey, now.getTime());

  const profile = await deps.store.profileByEmail(email);
  if (profile?.status === 'disabled') {
    throw new HttpError('ACCOUNT_DISABLED', MSG.disabled);
  }

  const attempt = await deps.store.latestAttempt(email);
  if (!attempt) {
    throw new HttpError('OTP_INVALID', codeWrong(MAX_FAIL), { remaining_attempts: MAX_FAIL });
  }
  if (attempt.invalidatedAt) {
    throw new HttpError('OTP_EXPIRED', MSG.codeExpired, { reason: 'invalidated' });
  }
  if (attempt.verifiedAt || now.getTime() - Date.parse(attempt.codeIssuedAt) > OTP_TTL_MS) {
    throw new HttpError('OTP_EXPIRED', MSG.codeExpired, { reason: 'expired' });
  }

  const verified = await deps.otp.verify(email, code);
  if (!verified) {
    const updated = await deps.store.recordFailure(email, attempt.codeIssuedAt, at);
    if (updated.invalidatedAt || updated.failCount >= MAX_FAIL) {
      throw new HttpError('OTP_EXPIRED', MSG.codeExpired, { reason: 'invalidated' });
    }
    const remaining = MAX_FAIL - updated.failCount;
    throw new HttpError('OTP_INVALID', codeWrong(remaining), { remaining_attempts: remaining });
  }

  const userId = profile?.id ?? verified.userId;
  let isNewUser = false;
  if (!profile) {
    await deps.store.insertProfile({
      id: userId,
      email,
      status: 'active',
      onboarded: false,
      agreedTermsVersion: terms,
      agreedAt: at,
      lastLoginAt: at,
    });
    isNewUser = true;
  } else {
    await deps.store.touchLogin(userId, at);
  }
  await deps.store.markVerified(email, attempt.codeIssuedAt, at);

  const session =
    verified.accessToken && verified.refreshToken
      ? deps.sessions.adopt({
          userId,
          email,
          accessToken: verified.accessToken,
          refreshToken: verified.refreshToken,
          expiresAt: verified.expiresAt ?? Math.floor(now.getTime() / 1000) + 3600,
        })
      : deps.sessions.issue({ userId, email });

  return { session, isNewUser, onboarded: profile?.onboarded ?? false };
}
