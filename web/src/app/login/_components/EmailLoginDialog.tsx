'use client';
/** P02 邮箱登录弹层：状态 S1/S2/S3/S25/S26/S27/S37。 */
import { Button } from '@/components/ui/Button';
import { fillCopy } from '@/lib/errors';
import type { CopyKey } from '@/lib/generated/error-map';
import { ErrLine, TermsCheckbox } from './LoginScreen';
import type { useLogin } from './use-login';

export function EmailLoginDialog({
  login,
  onClose,
}: {
  login: ReturnType<typeof useLogin>;
  onClose: () => void;
}) {
  const { s, dispatch, send, verify, left } = login;
  const err = s.error;
  const sendLabel =
    left > 0 ? `${left}s 后重发` : s.needResend || s.codeSent ? '重新获取' : '获取验证码';
  const sendDisabled = s.disabled || s.phase !== 'idle' || left > 0;
  const loginDisabled = s.disabled || s.phase !== 'idle' || s.code.length !== 6;
  return (
    // TODO(FE-1): 换成公共 Dialog（遮罩 rgba(0,0,0,.32)、focus trap、Esc 关闭）
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="p02-title"
      data-page="P02"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 px-4"
    >
      <div className="w-full max-w-md rounded-card bg-card p-6 shadow-card">
        <div className="flex items-center justify-between">
          <h2 id="p02-title" className="text-base text-ink">
            邮箱登录
          </h2>
          <button type="button" aria-label="关闭" onClick={onClose} className="text-sm text-fg-3">
            ✕
          </button>
        </div>
        {err?.cell === 'S25' ? (
          <p role="alert" data-copy-key={err.key} data-cell="S25" className="mt-4 text-sm text-ink">
            {fillCopy(err.key as CopyKey, err.vars)}
          </p>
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
              data-testid="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={100}
              value={s.email}
              onChange={(e) => dispatch({ type: 'SET_EMAIL', value: e.target.value })}
              className="h-10 rounded-card bg-muted px-4 text-sm text-ink shadow-emboss-pressed"
            />
            {err?.field === 'email' && <ErrLine k={err.key} />}
          </label>
          <div className="flex flex-col gap-1 text-xs text-fg-2">
            <label htmlFor="otp">验证码</label>
            <div className="flex gap-2">
              <input
                id="otp"
                data-testid="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={s.code}
                onChange={(e) => dispatch({ type: 'SET_CODE', value: e.target.value })}
                className="h-10 min-w-0 flex-1 rounded-card bg-muted px-4 text-sm text-ink shadow-emboss-pressed"
              />
              <Button
                type="button"
                data-testid="send-code"
                variant="secondary"
                disabled={sendDisabled}
                onClick={() => void send()}
              >
                {sendLabel}
              </Button>
            </div>
            {err?.field === 'code' && <ErrLine k={err.key} vars={err.vars} />}
          </div>
          <TermsCheckbox
            agreed={s.agreed}
            shake={s.shake}
            onChange={(v) => dispatch({ type: 'SET_AGREED', value: v })}
          />
          {err?.field === 'terms' && <ErrLine k={err.key} />}
          {err?.field === 'form' && err.cell !== 'S25' && (
            <span data-cell={err.cell}>
              <ErrLine k={err.key} vars={err.vars} />
            </span>
          )}
          <Button type="submit" data-testid="submit" size="lg" disabled={loginDisabled}>
            {s.phase === 'verifying' ? '登录中…' : '登录'}
          </Button>
        </form>
        <p className="mt-4 text-xs text-fg-3">未注册的邮箱验证后自动注册 · 验证码 10 分钟内有效</p>
      </div>
    </div>
  );
}
