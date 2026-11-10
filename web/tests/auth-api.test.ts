// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { MOCK_OTP, authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { ApiError } from '@/lib/errors';
import {
  completeOnboarding,
  getMe,
  logout,
  refreshSession,
  sendOtp,
  verifyOtp,
} from '@/lib/auth/api';
import { initialOtpState, otpReducer, type OtpEvent, type OtpState } from '@/lib/auth/otp-machine';
import { afterLoginPath } from '@/lib/auth/routes';
import { getAccessToken, setAccessToken } from '@/lib/api/session';

const run = (s: OtpState, ...evs: OtpEvent[]) => evs.reduce(otpReducer, s);
const ready = (email = 'new@example.com') =>
  run(initialOtpState(), { type: 'SET_AGREED', value: true }, { type: 'SET_EMAIL', value: email });
const apiErr = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected error');
};
const toEv = (e: ApiError, now = 0): OtpEvent => ({
  type: 'API_ERROR',
  code: e.code,
  details: e.details,
  retryAfter: e.retryAfter,
  now,
});

beforeEach(() => {
  server.use(...authHandlers);
  mockAuth.reset();
  setAccessToken(null);
  localStorage.clear();
});

describe('FE-2 调用层 × MSW（mock 白名单 / 频控 / 防爆破）', () => {
  it('AC-01-3 白名单内发码 204；60 秒内再发 429 RATE_LIMITED 带 Retry-After', async () => {
    await expect(sendOtp(' New@Example.com ', 'v1')).resolves.toBeUndefined();
    const e = await apiErr(sendOtp('new@example.com', 'v1'));
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.retryAfter).toBeGreaterThan(0);
    expect(otpReducer(ready(), toEv(e)).error?.vars).toEqual({ X: 1 });
  });
  it('AC-01-4 同邮箱当天已发 10 次 → RATE_LIMITED', async () => {
    mockAuth.setDailySent('new@example.com', 10);
    expect((await apiErr(sendOtp('new@example.com', 'v1'))).code).toBe('RATE_LIMITED');
  });
  it('AC-01-10 白名单外 → 403 NOT_INVITED', async () => {
    const e = await apiErr(sendOtp('outsider@example.com', 'v1'));
    expect([e.status, e.code]).toEqual([403, 'NOT_INVITED']);
  });
  it('AC-01-11 邮件服务失败 → 502 EMAIL_SEND_FAILED；S37 停用 → 403 ACCOUNT_DISABLED', async () => {
    expect((await apiErr(sendOtp('sendfail@example.com', 'v1'))).code).toBe('EMAIL_SEND_FAILED');
    expect((await apiErr(sendOtp('disabled@example.com', 'v1'))).code).toBe('ACCOUNT_DISABLED');
  });
  it('AC-01-6 连错 5 次后正确码也失效；第 1–4 次 n 依次为 4,3,2,1', async () => {
    await sendOtp('new@example.com', 'v1');
    const ns: unknown[] = [];
    for (let i = 0; i < 4; i++)
      ns.push(
        (await apiErr(verifyOtp('new@example.com', '000000', 'v1'))).details.remaining_attempts,
      );
    expect(ns).toEqual([4, 3, 2, 1]);
    expect((await apiErr(verifyOtp('new@example.com', '000000', 'v1'))).code).toBe('OTP_EXPIRED');
    expect((await apiErr(verifyOtp('new@example.com', MOCK_OTP, 'v1'))).code).toBe('OTP_EXPIRED');
  });
  it('AC-01-5 验证码过期 → OTP_EXPIRED', async () => {
    await sendOtp('new@example.com', 'v1');
    mockAuth.expire('new@example.com');
    expect((await apiErr(verifyOtp('new@example.com', MOCK_OTP, 'v1'))).code).toBe('OTP_EXPIRED');
  });
  it('AC-01-7 新用户验证通过 → 保存会话，去 P03；完成引导后 /me.onboarded=true', async () => {
    await sendOtp('new@example.com', 'v1');
    const r = await verifyOtp('new@example.com', MOCK_OTP, 'v1');
    expect(r.is_new_user).toBe(true);
    expect(afterLoginPath(r)).toBe('/onboarding');
    expect(getAccessToken()).toBe('mock-access');
    const spaces = await completeOnboarding(['dw']);
    expect(spaces.map((s) => s.name)).toEqual(['数据仓库', '读书']);
    expect((await getMe()).onboarded).toBe(true);
    expect((await apiErr(completeOnboarding(['dw']))).code).toBe('STATE_CONFLICT');
  });
  it('AC-01-8 老用户 → P04', async () => {
    await sendOtp('old@example.com', 'v1');
    const r = await verifyOtp('old@example.com', MOCK_OTP, 'v1');
    expect(r.is_new_user).toBe(false);
    expect(afterLoginPath(r)).toBe('/knowledge');
  });
  it('AC-03-2 跳过 → 只有读书空间', async () => {
    await sendOtp('new@example.com', 'v1');
    await verifyOtp('new@example.com', MOCK_OTP, 'v1');
    expect((await completeOnboarding([])).map((s) => s.type)).toEqual(['reading']);
  });
  it('C28 会话走 httpOnly cookie：登录后 refresh 成功、logout 后 401；全程不写 Web Storage', async () => {
    await sendOtp('old@example.com', 'v1');
    await verifyOtp('old@example.com', MOCK_OTP, 'v1');
    setAccessToken(null);
    expect((await refreshSession())?.access_token).toBe('mock-access');
    expect(getAccessToken()).toBe('mock-access');
    await logout();
    expect(getAccessToken()).toBeNull();
    expect(await refreshSession()).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('退出登录按前缀清本地数据', () => {
  it('logout 后 laoji:draft* 和导出任务被清掉，其他 key 保留', async () => {
    const { logout } = await import('@/lib/auth/api');
    localStorage.setItem('laoji:draft:u9:entry:e1', '{}');
    localStorage.setItem('laoji:draft-owner', 'u9');
    localStorage.setItem('laoji:export-job:u9', 'job-1');
    localStorage.setItem('laoji:export-job-warn:u9:job-1', '1');
    localStorage.setItem('other', 'keep');
    await logout();
    expect(localStorage.getItem('laoji:draft:u9:entry:e1')).toBeNull();
    expect(localStorage.getItem('laoji:draft-owner')).toBeNull();
    expect(localStorage.getItem('laoji:export-job:u9')).toBeNull();
    expect(localStorage.getItem('laoji:export-job-warn:u9:job-1')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
  });
});
