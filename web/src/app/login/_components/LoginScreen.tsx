'use client';
/**
 * P01 登录（desktop / 390 / 360 / 微信 toast 变体）。结构对照 design-v7/P01-login-*.html 与 PRD 附录 A。
 * 视觉细节（小己一家主视觉、背景拼贴、浮雕、移动端 toast 下移）等 FE-1 token/组件就绪后在 FE-7/FE-8 精修。
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { fillCopy } from '@/lib/errors';
import type { CopyKey } from '@/lib/generated/error-map';
import { track } from '@/lib/track';
import { EmailLoginDialog } from './EmailLoginDialog';
import { useLogin } from './use-login';

const TAGS = ['知识库', '面试准备', '读书 PPT', '对话'];
const WECHAT_TOAST_MS = 3000;

export function LoginScreen() {
  const login = useLogin();
  const { s, dispatch } = login;
  const [open, setOpen] = useState(false);
  const [wechatToast, setWechatToast] = useState(false);

  useEffect(() => {
    if (!wechatToast) return;
    const t = setTimeout(() => setWechatToast(false), WECHAT_TOAST_MS);
    return () => clearTimeout(t);
  }, [wechatToast]);

  const termsErr = s.error?.field === 'terms';
  const onEmailLogin = () => {
    // AC-01-1：未勾选协议点「邮箱登录」→ 提示 + 抖动，不发请求、不开弹层
    if (!s.agreed) {
      dispatch({ type: 'REQUEST_SEND', now: Date.now() });
      return;
    }
    setOpen(true);
  };
  const onWechat = () => {
    // AC-02-1：不受协议勾选影响，不发任何微信请求，只提示 + 埋点
    setWechatToast(true);
    track('wechat_login_placeholder_click', {
      page: 'P01',
      device: typeof window !== 'undefined' && window.innerWidth < 768 ? 'mobile' : 'desktop',
    });
  };

  return (
    <main
      data-page="P01"
      className="flex min-h-screen w-full flex-col items-center justify-center overflow-x-hidden bg-bg px-4 py-8"
    >
      {wechatToast && (
        // TODO(FE-1): 换成公共 Toast 组件
        <div
          role="status"
          data-copy-key="auth.wechat_soon"
          className="fixed left-1/2 top-4 z-50 -translate-x-1/2 rounded-pill bg-ink px-6 py-2 text-sm text-primary-fg shadow-card"
        >
          {fillCopy('auth.wechat_soon')}
        </div>
      )}
      <section className="w-full max-w-md rounded-card bg-card p-6 shadow-card">
        {/* TODO(FE-1): 小己 mini logo（data-role="mini"）与 xj-wave + family 主视觉资产 */}
        <div className="flex items-center gap-2">
          <span
            data-role="mini"
            aria-hidden
            className="inline-block h-8 w-8 rounded-pill bg-primary-soft"
          />
          <span className="text-base font-num text-ink">老己</span>
        </div>
        <p className="mt-4 text-xs text-fg-2">嗨，我是小己！</p>
        <h1 className="mt-2 text-title font-num text-ink">遇见自己，爱你老己</h1>
        <p className="mt-2 text-sm text-fg-2">整理知识、面试准备、读书出 PPT，一个账号全部打通。</p>
        <ul className="mt-4 flex flex-wrap gap-2">
          {TAGS.map((t) => (
            <li
              key={t}
              className="rounded-pill bg-muted px-4 py-1 text-xs text-fg-2 shadow-emboss-chip"
            >
              {t}
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-col gap-2">
          <Button data-testid="email-login" size="lg" onClick={onEmailLogin}>
            邮箱登录
          </Button>
          <Button data-testid="wechat-login" size="lg" variant="secondary" onClick={onWechat}>
            微信登录
            <span className="rounded-pill bg-orange-soft px-2 text-xs text-ink">即将开放</span>
          </Button>
        </div>
        <TermsCheckbox
          agreed={s.agreed}
          shake={s.shake}
          onChange={(v) => dispatch({ type: 'SET_AGREED', value: v })}
        />
        {termsErr && !open && <ErrLine k="auth.terms_required" />}
        <footer className="mt-6 text-xs text-fg-3">
          <a href="/help" className="underline">
            帮助
          </a>{' '}
          · 遇到问题？联系 mzpppplz@163.com
        </footer>
      </section>
      {open && <EmailLoginDialog login={login} onClose={() => setOpen(false)} />}
    </main>
  );
}

export function TermsCheckbox({
  agreed,
  shake,
  onChange,
}: {
  agreed: boolean;
  shake: number;
  onChange: (v: boolean) => void;
}) {
  return (
    // key=shake 让每次拦截都重新触发抖动动画；TODO(FE-1): 抖动动画类（animate-shake）由 token/全局样式提供
    <label
      key={shake}
      data-shake={shake}
      className={`mt-4 flex items-start gap-2 text-xs text-fg-2 ${shake ? 'animate-shake' : ''}`}
    >
      <input
        type="checkbox"
        data-testid="terms"
        checked={agreed}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        我已阅读并同意
        <a href="/terms" className="text-primary">
          《用户协议》
        </a>
        和
        <a href="/privacy" className="text-primary">
          《隐私政策》
        </a>
      </span>
    </label>
  );
}

export function ErrLine({ k, vars }: { k: string; vars?: Record<string, string | number> }) {
  // TODO(FE-1): 若 FE-A 出「按 key 渲染」的红字组件，替换此处（现有 ErrorText 只接 ApiError）
  return (
    <p role="alert" data-copy-key={k} className="mt-2 text-xs text-pink-deep">
      {fillCopy(k as CopyKey, vars)}
    </p>
  );
}
