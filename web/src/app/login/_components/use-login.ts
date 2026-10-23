'use client';
/** P01/P02 页面状态：把 otpReducer 接到真实接口上。冷却放在 P01 层，关闭弹层不重置倒计时。 */
import { useCallback, useEffect, useReducer, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError } from '@/lib/errors';
import { getPublicConfig, sendOtp, verifyOtp } from '@/lib/auth/api';
import { cooldownLeft, initialOtpState, otpReducer } from '@/lib/auth/otp-machine';
import { afterLoginPath } from '@/lib/auth/routes';
import { track } from '@/lib/track';

const FALLBACK_TERMS = 'v1'; // TODO(FE-1): usePublicConfig() 稳定后去掉兜底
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
  const [terms, setTerms] = useState(FALLBACK_TERMS);
  const [wechatEnabled, setWechatEnabled] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    getPublicConfig()
      .then((c) => {
        const cfg = c as { terms_version?: string; wechat_login_enabled?: boolean };
        if (cfg.terms_version) setTerms(cfg.terms_version);
        setWechatEnabled(!!cfg.wechat_login_enabled);
      })
      .catch(() => undefined);
  }, []);
  // 倒计时每秒刷新
  useEffect(() => {
    if (cooldownLeft(s, now) <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [s, now]);

  const send = useCallback(async () => {
    const t = Date.now();
    setNow(t);
    const next = otpReducer(s, { type: 'REQUEST_SEND', now: t });
    dispatch({ type: 'REQUEST_SEND', now: t });
    if (next.phase !== 'sending') return;
    try {
      await sendOtp(s.email, terms);
      dispatch({ type: 'SEND_OK', now: Date.now() });
    } catch (e) {
      dispatch(toEvent(e, Date.now()));
    }
  }, [s, terms]);

  const verify = useCallback(async () => {
    const next = otpReducer(s, { type: 'REQUEST_VERIFY' });
    dispatch({ type: 'REQUEST_VERIFY' });
    if (next.phase !== 'verifying') return;
    track('login_click', { method: 'email' });
    try {
      const r = await verifyOtp(s.email, s.code, terms);
      dispatch({ type: 'VERIFY_OK' });
      track('login_success', { method: 'email' });
      router.replace(afterLoginPath(r));
    } catch (e) {
      if (e instanceof ApiError) track('login_fail', { fail_reason: e.code });
      dispatch(toEvent(e, Date.now()));
    }
  }, [s, terms, router]);

  return { s, dispatch, send, verify, now, wechatEnabled, left: cooldownLeft(s, now) };
}
