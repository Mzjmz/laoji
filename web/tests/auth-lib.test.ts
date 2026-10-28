import { describe, expect, it } from 'vitest';
import { isValidEmail, normalizeEmail } from '@/lib/auth/email';
import {
  cooldownLeft,
  initialOtpState,
  otpReducer,
  rateLimitMinutes,
  sendCodeSeconds,
  type OtpEvent,
  type OtpState,
} from '@/lib/auth/otp-machine';
import {
  canConfirm,
  categoryCount,
  confirmLabel,
  roleOptions,
  toggleRole,
  totalCategories,
} from '@/lib/auth/onboarding';
import { findRoleTemplate, loadRoleTemplates } from '@/lib/auth/role-templates';
import { afterLoginPath } from '@/lib/auth/routes';

const run = (s: OtpState, ...evs: OtpEvent[]) => evs.reduce(otpReducer, s);
const ready = (email = 'new@example.com') =>
  run(initialOtpState(), { type: 'SET_AGREED', value: true }, { type: 'SET_EMAIL', value: email });

describe('FE-2 邮箱规则', () => {
  it('去首尾空格并转小写', () =>
    expect(normalizeEmail('  Foo@Example.COM ')).toBe('foo@example.com'));
  it('AC-01-2 abc@ 不合法', () => {
    expect(isValidEmail('abc@')).toBe(false);
    expect(isValidEmail('a@b.cn')).toBe(true);
  });
});

describe('FE-2 P02 状态机', () => {
  it('AC-01-1 未勾选协议：获取验证码不进入 sending，提示 auth.terms_required 并抖动', () => {
    const s = run(
      initialOtpState(),
      { type: 'SET_EMAIL', value: 'new@example.com' },
      { type: 'REQUEST_SEND', now: 0 },
    );
    expect(s.phase).toBe('idle');
    expect(s.error?.key).toBe('auth.terms_required');
    expect(s.shake).toBe(1);
  });
  it('AC-01-1 未勾选协议：登录同样拦截', () => {
    const s = run(
      initialOtpState(),
      { type: 'SET_EMAIL', value: 'new@example.com' },
      { type: 'SET_CODE', value: '123456' },
      { type: 'REQUEST_VERIFY' },
    );
    expect(s.phase).toBe('idle');
    expect(s.error?.key).toBe('auth.terms_required');
  });
  it('AC-01-2 邮箱非法：auth.email_invalid，不发请求', () => {
    const s = run(ready('abc@'), { type: 'REQUEST_SEND', now: 0 });
    expect(s.phase).toBe('idle');
    expect(s.error).toMatchObject({ field: 'email', key: 'auth.email_invalid' });
  });
  it('AC-01-3 发码成功进入 60 秒倒计时，倒计时内再点无效', () => {
    let s = run(ready(), { type: 'REQUEST_SEND', now: 0 });
    expect(s.phase).toBe('sending');
    s = run(s, { type: 'SEND_OK', now: 1000 });
    expect(cooldownLeft(s, 1000)).toBe(60);
    expect(sendCodeSeconds(s, 1000)).toBe(60);
    // 按钮 now 比冷却起点早 1ms 时，Math.ceil 得到 61，标签压回 60。
    expect(cooldownLeft(s, 999)).toBe(61);
    expect(sendCodeSeconds(s, 999)).toBe(60);
    expect(cooldownLeft(s, 31_000)).toBe(30);
    expect(sendCodeSeconds(s, 31_000)).toBe(30);
    expect(run(s, { type: 'REQUEST_SEND', now: 2000 })).toBe(s);
    expect(run(s, { type: 'REQUEST_SEND', now: 61_000 }).phase).toBe('sending');
  });
  it('关闭弹层不重置倒计时：以 cooldownUntil 重建状态仍在冷却', () => {
    const s = run(ready(), { type: 'REQUEST_SEND', now: 0 }, { type: 'SEND_OK', now: 0 });
    expect(cooldownLeft(initialOtpState(s.cooldownUntil), 10_000)).toBe(50);
  });
  it('验证码只保留 6 位数字；不足 6 位登录忽略', () => {
    let s = run(ready(), { type: 'SET_CODE', value: '12a34' });
    expect(s.code).toBe('1234');
    expect(run(s, { type: 'REQUEST_VERIFY' })).toBe(s);
    s = run(s, { type: 'SET_CODE', value: '1234567' });
    expect(s.code).toBe('123456');
  });
  it('AC-01-4 RATE_LIMITED：X = 剩余冷却分钟向上取整，最少 1', () => {
    expect(rateLimitMinutes(30)).toBe(1);
    expect(rateLimitMinutes(61)).toBe(2);
    expect(rateLimitMinutes(undefined)).toBe(1);
    const s = otpReducer(ready(), {
      type: 'API_ERROR',
      code: 'RATE_LIMITED',
      retryAfter: 3600,
      now: 0,
    });
    expect(s.error).toMatchObject({ key: 'auth.rate_limited', vars: { X: 60 }, cell: 'S27' });
    expect(cooldownLeft(s, 0)).toBe(3600);
    expect(sendCodeSeconds(s, 0)).toBe(3600);
  });
  it('AC-01-6 OTP_INVALID 显示剩余次数 n', () => {
    const s = otpReducer(ready(), {
      type: 'API_ERROR',
      code: 'OTP_INVALID',
      details: { remaining_attempts: 3 },
      now: 0,
    });
    expect(s.error).toMatchObject({ field: 'code', key: 'auth.code_wrong', vars: { n: 3 } });
  });
  it('AC-01-5 OTP_EXPIRED → auth.code_expired（S3），清空验证码并要求重新获取', () => {
    const s = otpReducer(run(ready(), { type: 'SET_CODE', value: '111111' }), {
      type: 'API_ERROR',
      code: 'OTP_EXPIRED',
      now: 0,
    });
    expect(s.error).toMatchObject({ key: 'auth.code_expired', cell: 'S3' });
    expect(s.code).toBe('');
    expect(s.needResend).toBe(true);
  });
  it('AC-01-6 OTP_EXPIRED reason=invalidated → auth.code_invalidated，清空倒计时后可重新获取', () => {
    const start = { ...ready(), code: '111111', codeSent: true, cooldownUntil: 60_000 };
    const s = otpReducer(start, {
      type: 'API_ERROR',
      code: 'OTP_EXPIRED',
      details: { reason: 'invalidated' },
      now: 0,
    });
    expect(s.error).toMatchObject({
      key: 'auth.code_invalidated',
      code: 'OTP_EXPIRED',
      cell: 'S3',
    });
    expect(s.code).toBe('');
    expect(s.needResend).toBe(true);
    expect(cooldownLeft(s, 0)).toBe(0);
  });
  it('AC-01-5 OTP_EXPIRED reason=expired 仍是 auth.code_expired', () => {
    const s = otpReducer(
      { ...ready(), code: '111111' },
      {
        type: 'API_ERROR',
        code: 'OTP_EXPIRED',
        details: { reason: 'expired' },
        now: 0,
      },
    );
    expect(s.error).toMatchObject({ key: 'auth.code_expired', cell: 'S3' });
    expect(s.needResend).toBe(true);
    expect(s.code).toBe('');
  });
  it('AC-01-6 OTP_INVALID remaining_attempts=0 视同作废，提示 auth.code_invalidated', () => {
    const start = { ...ready(), code: '111111', cooldownUntil: 60_000 };
    const s = otpReducer(start, {
      type: 'API_ERROR',
      code: 'OTP_INVALID',
      details: { remaining_attempts: 0 },
      now: 0,
    });
    expect(s.error).toMatchObject({
      key: 'auth.code_invalidated',
      code: 'OTP_EXPIRED',
      cell: 'S3',
    });
    expect(s.needResend).toBe(true);
    expect(s.code).toBe('');
    expect(cooldownLeft(s, 0)).toBe(0);
  });
  it('S37 ACCOUNT_DISABLED：按钮置灰，后续操作无效', () => {
    const s = otpReducer(ready('disabled@example.com'), {
      type: 'API_ERROR',
      code: 'ACCOUNT_DISABLED',
      now: 0,
    });
    expect(s.disabled).toBe(true);
    expect(s.error).toMatchObject({ key: 'auth.account_disabled', cell: 'S37' });
    expect(run(s, { type: 'REQUEST_SEND', now: 0 })).toBe(s);
  });
  it('AC-01-10 NOT_INVITED → S25；AC-01-11 EMAIL_SEND_FAILED → S26 + 重新获取', () => {
    expect(
      otpReducer(ready(), { type: 'API_ERROR', code: 'NOT_INVITED', now: 0 }).error,
    ).toMatchObject({ key: 'auth.not_invited', cell: 'S25' });
    const s = otpReducer(ready(), { type: 'API_ERROR', code: 'EMAIL_SEND_FAILED', now: 0 });
    expect(s.error).toMatchObject({ key: 'auth.send_failed', cell: 'S26' });
    expect(s.needResend).toBe(true);
  });
  it('未知错误兜底 common.error（S39）', () => {
    expect(
      otpReducer(ready(), { type: 'API_ERROR', code: 'INTERNAL_ERROR', now: 0 }).error,
    ).toMatchObject({ key: 'common.error', cell: 'S39' });
  });
});

describe('FE-2 P03 引导逻辑', () => {
  it('AC-03-4 未选置灰；AC-03-3 大数据开发 8 个分类；按钮文案带已选数', () => {
    expect(canConfirm([])).toBe(false);
    const sel = toggleRole([], 'bigdata');
    expect(canConfirm(sel)).toBe(true);
    expect(totalCategories(sel)).toBe(8);
    expect(confirmLabel(toggleRole(sel, 'dw'))).toBe('进入知识库 · 已选 2 个');
    expect(toggleRole(sel, 'bigdata')).toEqual([]);
  });
  it('AC-03-1 只选数据仓库 → 7 个分类', () => expect(totalCategories(['dw'])).toBe(7));
});

describe('FE-2 岗位模板与登录去向', () => {
  it('AC-03-3 卡面分类数由 categories.length 得出（8/7/7）', () => {
    expect(roleOptions().map((r) => [r.key, categoryCount(r)])).toEqual([
      ['bigdata', 8],
      ['data_dev', 7],
      ['dw', 7],
    ]);
    expect(loadRoleTemplates().roles.every((r) => r.categories.length === categoryCount(r))).toBe(
      true,
    );
    expect(findRoleTemplate('nope')).toBeUndefined();
  });
  it('登录去向：新用户或未引导 → P03，老用户 → P04', () => {
    expect(afterLoginPath({ is_new_user: true, onboarded: false })).toBe('/onboarding');
    expect(afterLoginPath({ is_new_user: false, onboarded: false })).toBe('/onboarding');
    expect(afterLoginPath({ is_new_user: false, onboarded: true })).toBe('/knowledge');
  });
});
