/**
 * P02 邮箱登录弹层状态机（纯函数，便于单测；UI 只负责 dispatch 和渲染）。
 * 规则来源：PRD §2.1、附录 A P02、AC-01-1~11、错误码-UI对照表。
 * - 未勾选协议：获取验证码 / 登录都不发请求，提示 auth.terms_required（S1，勾选框抖动）。
 * - 邮箱非法：auth.email_invalid，不发请求（S2）。
 * - 发码成功：60 秒倒计时；关闭弹层不重置（cooldownUntil 存在弹层外）。
 * - 403 NOT_INVITED → S25 正文；403 ACCOUNT_DISABLED → S37 红字 + 按钮置灰；
 *   502 EMAIL_SEND_FAILED → S26 红字 + 「重新获取」；429 RATE_LIMITED → S27 auth.rate_limited（X 分钟，向上取整最少 1）。
 * - 400 OTP_INVALID → auth.code_wrong（n=remaining_attempts）；n=0 视同作废 → auth.code_invalidated。
 *   OTP_EXPIRED 且 details.reason=invalidated → auth.code_invalidated；其余 OTP_EXPIRED → auth.code_expired（S3）。以上都需重新获取。
 */
import { resolveError, type ErrorCode } from '@/lib/errors';
import { isValidCode, isValidEmail } from './email';

export const COOLDOWN_S = 60;
export type ErrField = 'terms' | 'email' | 'code' | 'form';
export interface FormError {
  field: ErrField;
  key: string;
  vars?: Record<string, number | string>;
  code?: ErrorCode;
  cell?: string;
}

export interface OtpState {
  email: string;
  code: string;
  agreed: boolean;
  phase: 'idle' | 'sending' | 'verifying' | 'done';
  cooldownUntil: number; // ms 时间戳；0 = 无冷却
  codeSent: boolean;
  needResend: boolean; // 码过期/作废/发送失败后需重新获取
  disabled: boolean; // 账号停用：按钮置灰
  shake: number; // 协议勾选框抖动计数（每次 +1 触发动画）
  error: FormError | null;
}
export const initialOtpState = (cooldownUntil = 0): OtpState => ({
  email: '',
  code: '',
  agreed: false,
  phase: 'idle',
  cooldownUntil,
  codeSent: false,
  needResend: false,
  disabled: false,
  shake: 0,
  error: null,
});

export type OtpEvent =
  | { type: 'SET_EMAIL'; value: string }
  | { type: 'SET_CODE'; value: string }
  | { type: 'SET_AGREED'; value: boolean }
  | { type: 'REQUEST_SEND'; now: number }
  | { type: 'SEND_OK'; now: number }
  | { type: 'REQUEST_VERIFY' }
  | { type: 'VERIFY_OK' }
  | {
      type: 'API_ERROR';
      code: ErrorCode;
      details?: Record<string, unknown>;
      retryAfter?: number;
      now: number;
    };

export const cooldownLeft = (s: Pick<OtpState, 'cooldownUntil'>, now: number) =>
  Math.max(0, Math.ceil((s.cooldownUntil - now) / 1000));

/**
 * 发码按钮上的秒数。60 秒冷却与 cooldownUntil 用同一时刻起算；
 * 按钮上的 now 略早时 Math.ceil 会得到 61，这里压回 60。
 * 更长的限流（按小时）仍显示真实剩余秒数。
 */
export function sendCodeSeconds(s: Pick<OtpState, 'cooldownUntil'>, now: number): number {
  const left = cooldownLeft(s, now);
  const remainMs = Math.max(0, s.cooldownUntil - now);
  if (remainMs <= (COOLDOWN_S + 1) * 1000) return Math.min(COOLDOWN_S, left);
  return left;
}

/** auth.rate_limited 的 X：剩余冷却分钟数，向上取整，最少 1。 */
export const rateLimitMinutes = (retryAfterS?: number) =>
  Math.max(1, Math.ceil((retryAfterS ?? 60) / 60));

/** 前端门禁：返回要拦下的错误；null 表示可以发请求。 */
function gate(s: OtpState): FormError | null {
  if (!s.agreed) return { field: 'terms', key: 'auth.terms_required', cell: 'S1' };
  if (!isValidEmail(s.email)) return { field: 'email', key: 'auth.email_invalid', cell: 'S2' };
  return null;
}

export function otpReducer(s: OtpState, e: OtpEvent): OtpState {
  switch (e.type) {
    case 'SET_EMAIL':
      return { ...s, email: e.value, error: s.error?.field === 'email' ? null : s.error };
    case 'SET_CODE':
      return {
        ...s,
        code: e.value.replace(/\D/g, '').slice(0, 6),
        error: s.error?.field === 'code' ? null : s.error,
      };
    case 'SET_AGREED':
      return { ...s, agreed: e.value, error: s.error?.field === 'terms' ? null : s.error };
    case 'REQUEST_SEND': {
      if (s.disabled || s.phase !== 'idle' || cooldownLeft(s, e.now) > 0) return s;
      const g = gate(s);
      if (g) return { ...s, error: g, shake: g.field === 'terms' ? s.shake + 1 : s.shake };
      return { ...s, phase: 'sending', error: null };
    }
    case 'SEND_OK':
      return {
        ...s,
        phase: 'idle',
        codeSent: true,
        needResend: false,
        code: '',
        cooldownUntil: e.now + COOLDOWN_S * 1000,
      };
    case 'REQUEST_VERIFY': {
      // 验证码不足 6 位时「登录」按钮本身置灰，这里直接忽略
      if (s.disabled || s.phase !== 'idle' || (s.agreed && !isValidCode(s.code))) return s;
      const g = gate(s);
      if (g) return { ...s, error: g, shake: g.field === 'terms' ? s.shake + 1 : s.shake };
      return { ...s, phase: 'verifying', error: null };
    }
    case 'VERIFY_OK':
      return { ...s, phase: 'done', error: null };
    case 'API_ERROR': {
      const base = { ...s, phase: 'idle' as const };
      const d = e.details ?? {};
      switch (e.code) {
        case 'TERMS_NOT_AGREED':
          return {
            ...base,
            error: { field: 'terms', key: 'auth.terms_required', code: e.code, cell: 'S1' },
            shake: s.shake + 1,
          };
        case 'VALIDATION_ERROR':
          return {
            ...base,
            error: { field: 'email', key: 'auth.email_invalid', code: e.code, cell: 'S2' },
          };
        case 'NOT_INVITED':
          return {
            ...base,
            error: { field: 'form', key: 'auth.not_invited', code: e.code, cell: 'S25' },
          };
        case 'ACCOUNT_DISABLED':
          return {
            ...base,
            disabled: true,
            error: { field: 'form', key: 'auth.account_disabled', code: e.code, cell: 'S37' },
          };
        case 'EMAIL_SEND_FAILED':
          return {
            ...base,
            needResend: true,
            error: { field: 'form', key: 'auth.send_failed', code: e.code, cell: 'S26' },
          };
        case 'RATE_LIMITED': {
          const sec = e.retryAfter ?? 60;
          return {
            ...base,
            cooldownUntil: Math.max(s.cooldownUntil, e.now + sec * 1000),
            error: {
              field: 'form',
              key: 'auth.rate_limited',
              vars: { X: rateLimitMinutes(sec) },
              code: e.code,
              cell: 'S27',
            },
          };
        }
        case 'OTP_INVALID': {
          const n = typeof d.remaining_attempts === 'number' ? d.remaining_attempts : undefined;
          // n=0 视同作废（后端第 5 次错误应直接返回 OTP_EXPIRED，这里兜底）
          if (n === 0)
            return {
              ...base,
              needResend: true,
              code: '',
              cooldownUntil: 0,
              error: {
                field: 'code',
                key: 'auth.code_invalidated',
                code: 'OTP_EXPIRED',
                cell: 'S3',
              },
            };
          return {
            ...base,
            error: {
              field: 'code',
              key: 'auth.code_wrong',
              vars: n === undefined ? {} : { n },
              code: e.code,
            },
          };
        }
        case 'OTP_EXPIRED': {
          const key = resolveError({ code: e.code, message: '', details: d }).key;
          return {
            ...base,
            needResend: true,
            code: '',
            cooldownUntil: 0,
            error: { field: 'code', key, code: e.code, cell: 'S3' },
          };
        }
        default:
          return {
            ...base,
            error: { field: 'form', key: 'common.error', code: e.code, cell: 'S39' },
          };
      }
    }
  }
}
