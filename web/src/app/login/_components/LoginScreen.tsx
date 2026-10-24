'use client';
/**
 * P01 登录（desktop / 390 / 360 / 微信 toast 变体）。结构对照 design-v7/P01-login-*.html 与 PRD 附录 A。
 * 视觉细节（小己一家主视觉、背景拼贴、浮雕、移动端 toast 下移）等 FE-1 token/组件就绪后在 FE-7/FE-8 精修。
 */
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { useToast } from '@/components/ui/Toast';
import { FAMILY, XiaojiFamily, XiaojiMini, XiaojiPose } from '@/components/ui/Xiaoji';
import { t } from '@/lib/i18n';
import { track } from '@/lib/track';
import { EmailLoginDialog } from './EmailLoginDialog';
import { useLogin } from './use-login';

const TAGS = ['知识库', '面试准备', '读书 PPT', '对话'];

export function LoginScreen() {
  const login = useLogin();
  const { s, dispatch } = login;
  const toast = useToast();
  const [open, setOpen] = useState(false);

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
    toast(t('auth.wechat_soon'), 'auth.wechat_soon');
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
      <section className="w-full max-w-md rounded-card bg-card p-6 shadow-card">
        <div className="flex items-center gap-2">
          <XiaojiMini />
          <span className="text-base font-num text-ink">老己</span>
        </div>
        <div className="mt-4 flex flex-wrap items-end justify-center gap-2">
          <XiaojiPose pose="wave" />
          {FAMILY.map((member) => (
            <XiaojiFamily key={member} member={member} />
          ))}
        </div>
        <p className="mt-4 text-xs text-fg-2">嗨，我是小己！</p>
        <h1 className="mt-2 text-title font-num text-ink">遇见自己，爱你老己</h1>
        <p className="mt-2 text-sm text-fg-2">整理知识、面试准备、读书出 PPT，一个账号全部打通。</p>
        <ul className="mt-4 flex flex-wrap gap-2">
          {TAGS.map((tag) => (
            <li
              key={tag}
              className="rounded-pill bg-muted px-4 py-1 text-xs text-fg-2 shadow-emboss-chip"
            >
              {tag}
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
        {termsErr && !open && (
          <div className="mt-2">
            <ErrorText copyKey="auth.terms_required" />
          </div>
        )}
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
    // key=shake：每次拦截递增，重挂载以重播 animate-shake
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
