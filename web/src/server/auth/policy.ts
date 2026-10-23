import { HttpError, invalid } from '@/server/http/respond';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';

/** 与前端 isValidEmail 同一规则（PRD §2.1：去空格、转小写、最长 100）。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_RE = /^[0-9]{6}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

export const OTP_TTL_MS = 600_000;
export const COOLDOWN_MS = 60_000;
export const IP_WINDOW_MS = 3_600_000;
export const VERIFY_IP_LIMIT = 30;
export const MAX_FAIL = 5;
export const ACCESS_TTL_SEC = 3600;
export const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
export const DEFAULT_EMAIL_DAILY = 10;
export const DEFAULT_IP_HOURLY = 20;

export const MSG = {
  email: '邮箱格式不正确',
  terms: '请先阅读并同意用户协议和隐私政策',
  notInvited:
    '老己还在小范围内测，这个邮箱暂时不在邀请名单里。想参加可以发邮件到 mzpppplz@163.com。',
  sendFailed: '发送失败，请稍后重试',
  rate: '操作太频繁，请稍后再试',
  codeExpired: '验证码已过期，请重新获取',
  disabled: '账号已停用',
  unauthorized: '登录已过期，请重新登录',
  unavailable: '服务暂时不可用，请稍后再试',
  codeFormat: '验证码格式不正确',
} as const;

export function codeWrong(remaining: number): string {
  return `验证码错误，还可尝试 ${remaining} 次`;
}

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('email', 'must_be_string');
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > 100 || !EMAIL_RE.test(email)) {
    throw new HttpError('VALIDATION_ERROR', MSG.email, {
      field: 'email',
      reason: 'invalid_format',
    });
  }
  return email;
}

export function normalizeCode(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('code', 'must_be_string');
  const code = raw.trim();
  if (!CODE_RE.test(code)) {
    throw new HttpError('VALIDATION_ERROR', MSG.codeFormat, {
      field: 'code',
      reason: 'invalid_format',
    });
  }
  return code;
}

/** 缺省或空白视为未同意；是否与当前协议版本一致由领域层比对。 */
export function readTerms(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new HttpError('TERMS_NOT_AGREED', MSG.terms);
  }
  return raw.trim();
}

export function clientIp(req: Request): string | null {
  const xff = req.headers.get('x-forwarded-for');
  const raw = (xff?.split(',')[0] ?? req.headers.get('x-real-ip') ?? '').trim();
  if (!raw || raw.length > 64) return null;
  const ip = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw;
  if (IPV4.test(ip) && ip.split('.').every((n) => Number(n) <= 255)) return ip;
  if (ip.includes(':') && IPV6.test(ip)) return ip;
  return null;
}

export function rateLimited(scope: string, retryAfterSec: number): HttpError {
  const sec = Math.max(1, Math.ceil(retryAfterSec));
  return new HttpError('RATE_LIMITED', MSG.rate, { scope }, { 'Retry-After': String(sec) });
}

/** 上海日结束前的秒数（日限额 Retry-After）。 */
export function secondsUntilShanghaiMidnight(now: Date): number {
  const end = Date.parse(shanghaiDayEnd(shanghaiDate(now)));
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

export function secondsRemaining(deadlineMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((deadlineMs - nowMs) / 1000));
}
