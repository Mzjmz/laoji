'use client';
/** P02 邮箱登录弹层：状态 S1/S2/S3/S25/S26/S27/S37。 */
import { useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { hasKey, t } from '@/lib/i18n';
import { TermsCheckbox, focusRing } from './LoginScreen';
import type { useLogin } from './use-login';

function FieldError({ k, vars }: { k: string; vars?: Record<string, string | number> }) {
  if (!hasKey(k)) return null;
  return (
    <div className="mt-2">
      <ErrorText copyKey={k} vars={vars} />
    </div>
  );
}

export function EmailLoginDialog({
  login,
  onClose,
  localTrial = false,
}: {
  login: ReturnType<typeof useLogin>;
  onClose: () => void;
  /** 服务端算好的布尔。为 true 时提示验证码在本机收件箱，不暴露 env。 */
  localTrial?: boolean;
}) {
  const { s, dispatch, send, verify, left, configState, retryConfig } = login;
  const configReady = configState === 'ready';
  const emailRef = useRef<HTMLInputElement>(null);
  const err = s.error;
  const sendLoading = !configReady;
  const sendLabel = sendLoading
    ? t('common.loading')
    : left > 0
      ? `${left}s 后重发`
      : s.needResend || s.codeSent
        ? '重新获取'
        : '获取验证码';
  const sendDisabled = !configReady || s.disabled || s.phase !== 'idle' || left > 0;
  const loginDisabled = !configReady || s.disabled || s.phase !== 'idle' || s.code.length !== 6;
  return (
    <Dialog open onClose={onClose} title="邮箱登录" initialFocusRef={emailRef}>
      {/* 公共 Dialog 不转发 data-*，页面标记放在对话框内容根上；role=dialog 由 Dialog 提供 */}
      <div data-page="P02" className="w-full min-w-0 overflow-x-hidden">
        <div className="flex justify-end">
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className={`inline-flex h-11 w-11 items-center justify-center text-sm text-fg-3 ${focusRing}`}
          >
            ✕
          </button>
        </div>
        {configState === 'error' && (
          <div data-testid="config-error" className="mt-4 flex items-center gap-2">
            <ErrorText copyKey="config.load_failed" />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="config-retry"
              className={focusRing}
              onClick={retryConfig}
            >
              重试
            </Button>
          </div>
        )}
        {err && err.cell === 'S25' && hasKey(err.key) ? (
          <ErrorText copyKey={err.key} vars={err.vars} data-cell="S25" className="mt-4" />
        ) : null}
        <form
          className="mt-4 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-fg-2">
            邮箱
            <input
              ref={emailRef}
              data-testid="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={100}
              value={s.email}
              onChange={(e) => dispatch({ type: 'SET_EMAIL', value: e.target.value })}
              className={`h-11 w-full min-w-0 rounded-card bg-muted px-4 text-sm text-ink shadow-emboss-pressed ${focusRing}`}
            />
            {err?.field === 'email' && <FieldError k={err.key} />}
          </label>
          {/* Tab 与看见的顺序：邮箱、协议勾选、获取验证码、验证码输入。 */}
          <TermsCheckbox
            agreed={s.agreed}
            shake={s.shake}
            onChange={(v) => dispatch({ type: 'SET_AGREED', value: v })}
          />
          {err?.field === 'terms' && <FieldError k={err.key} />}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Button
              type="button"
              data-testid="send-code"
              data-copy-key={sendLoading ? 'common.loading' : undefined}
              variant="secondary"
              className={`min-h-11 w-full sm:w-auto ${focusRing}`}
              disabled={sendDisabled}
              onClick={() => void send()}
            >
              {sendLabel}
            </Button>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-fg-2">
              验证码
              <input
                id="otp"
                data-testid="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={s.code}
                onChange={(e) => dispatch({ type: 'SET_CODE', value: e.target.value })}
                className={`h-11 w-full min-w-0 rounded-card bg-muted px-4 text-sm text-ink shadow-emboss-pressed ${focusRing}`}
              />
            </label>
          </div>
          {err?.field === 'code' && <FieldError k={err.key} vars={err.vars} />}
          {err?.field === 'form' && err.cell !== 'S25' && (
            <span data-cell={err.cell}>
              <FieldError k={err.key} vars={err.vars} />
            </span>
          )}
          <Button
            type="submit"
            data-testid="submit"
            size="lg"
            className={`w-full ${focusRing}`}
            disabled={loginDisabled}
          >
            {s.phase === 'verifying' ? '登录中…' : '登录'}
          </Button>
        </form>
        <p className="mt-4 text-xs text-fg-3">未注册的邮箱验证后自动注册 · 验证码 10 分钟内有效</p>
        {localTrial ? (
          <p className="mt-2 break-words text-xs text-fg-3" data-copy-key="auth.local_mailbox_hint">
            {t('auth.local_mailbox_hint')}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
