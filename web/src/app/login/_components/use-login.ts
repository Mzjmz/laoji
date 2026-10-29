'use client';
/** P01/P02 页面状态：把 otpReducer 接到真实接口上。冷却放在 P01 层，关闭弹层不重置倒计时。 */
import { useCallback, useEffect, useReducer, useState } from 'react';
import { useRouter } from 'next/navigation';
import { usePublicConfig } from '@/lib/api/hooks';
import { ApiError } from '@/lib/errors';
import { sendOtp, verifyOtp } from '@/lib/auth/api';
import { cooldownLeft, initialOtpState, otpReducer, sendCodeSeconds } from '@/lib/auth/otp-machine';
import { afterLoginPath } from '@/lib/auth/routes';
import { track } from '@/lib/track';

const toEvent = (e: unknown, now: number) =>
  e instanceof ApiError
    ? {
        type: 'API_ERROR' as const,
        code: e.code,
        details: e.details,
        retryAfter: e.retryAfter,
        now,
      }
    : { type: 'API_ERROR' as const, code: 'INTERNAL_ERROR' as const, now };

export function useLogin() {
  const router = useRouter();
  const [s, dispatch] = useReducer(otpReducer, undefined, () => initialOtpState());
  const config = usePublicConfig();
  // 条款版本只用服务端 /config/public 给的值（裁定：去掉兜底）；未到或失败时禁止发码/登录。
  const terms = config.data?.terms_version || undefined;
  const configState: 'loading' | 'error' | 'ready' = terms
    ? 'ready'
    : config.isError
      ? 'error'
      : 'loading';
  const { refetch } = config;
  const retryConfig = useCallback(() => void refetch(), [refetch]);
  const wechatEnabled = !!config.data?.wechat_login_enabled;
  const [now, setNow] = useState(() => Date.now());

  // 倒计时每秒刷新
  useEffect(() => {
    if (cooldownLeft(s, now) <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [s, now]);

  const send = useCallback(async () => {
    if (!terms) return;
    const started = Date.now();
    const next = otpReducer(s, { type: 'REQUEST_SEND', now: started });
    dispatch({ type: 'REQUEST_SEND', now: started });
    if (next.phase !== 'sending') return;
    try {
      await sendOtp(s.email, terms);
      // 冷却与按钮用同一个完成时刻，避免按钮 now 更早时 Math.ceil 出 61。
      const finished = Date.now();
      setNow(finished);
      dispatch({ type: 'SEND_OK', now: finished });
    } catch (e) {
      const finished = Date.now();
      setNow(finished);
      dispatch(toEvent(e, finished));
    }
  }, [s, terms]);

  const verify = useCallback(async () => {
    if (!terms) return;
    const next = otpReducer(s, { type: 'REQUEST_VERIFY' });
    dispatch({ type: 'REQUEST_VERIFY' });
    if (next.phase !== 'verifying') return;
    track('login_click', { method: 'email' });
    try {
      const r = await verifyOtp(s.email, s.code, terms);
      dispatch({ type: 'VERIFY_OK' });
      track('login_success', { method: 'email' });
      const returnTo = new URLSearchParams(window.location.search).get('next');
      router.replace(afterLoginPath(r, returnTo));
    } catch (e) {
      if (e instanceof ApiError) track('login_fail', { fail_reason: e.code });
      dispatch(toEvent(e, Date.now()));
    }
  }, [s, terms, router]);

  return {
    s,
    dispatch,
    send,
    verify,
    now,
    wechatEnabled,
    configState,
    retryConfig,
    left: sendCodeSeconds(s, now),
  };
}
