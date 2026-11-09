'use client';
/**
 * P01 登录（desktop / 390 / 360 / 微信 toast 变体）。结构对照 design-v7/P01-login-*.html 与 PRD 附录 A。
 * 窄屏（design-v7：390 稿等比收到 360）：单列卡片、标签换行、按钮通栏。
 * 移动端微信 toast 时整页下移，顶部留白 48px → 96px（pt-12 → pt-24），提示不挡内容。
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { useToast } from '@/components/ui/Toast';
import { FAMILY, XiaojiFamily, XiaojiMini, XiaojiPose } from '@/components/ui/Xiaoji';
import { t } from '@/lib/i18n';
import { track } from '@/lib/track';
import { EmailLoginDialog } from './EmailLoginDialog';
import { useLogin } from './use-login';

const TAGS = ['知识库', '面试准备', '读书 PPT', '对话'];

/** 内描边。父级 overflow-x-hidden 会裁掉向外的焦点环。 */
export const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2';

export function LoginScreen({ localTrial = false }: { localTrial?: boolean }) {
  const login = useLogin();
  const { s, dispatch } = login;
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(false);
  const shiftTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (shiftTimer.current) window.clearTimeout(shiftTimer.current);
    },
    [],
  );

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
    const mobile = typeof window !== 'undefined' && window.innerWidth < 768;
    track('wechat_login_placeholder_click', {
      page: 'P01',
      device: mobile ? 'mobile' : 'desktop',
    });
    if (mobile) {
      setShift(true);
      if (shiftTimer.current) window.clearTimeout(shiftTimer.current);
      shiftTimer.current = window.setTimeout(() => setShift(false), 3000);
    }
  };

  return (
    <main
      data-page="P01"
      data-toast-shift={shift ? '1' : '0'}
      className={`flex min-h-screen w-full min-w-0 flex-col items-center overflow-x-hidden bg-bg px-4 pb-8 ${shift ? 'justify-start pt-24' : 'justify-center pt-12'}`}
    >
      <section className="w-full min-w-0 max-w-md rounded-card bg-card p-6 shadow-card">
        <div className="flex items-center gap-2">
          <XiaojiMini />
          <span className="text-base font-num text-ink">老己</span>
        </div>
        <div className="mt-4 flex w-full min-w-0 flex-wrap items-end justify-center gap-2">
          <XiaojiPose pose="wave" className="h-auto max-w-full" />
          {FAMILY.map((member) => (
            <XiaojiFamily key={member} member={member} className="h-auto max-w-full" />
          ))}
        </div>
        <p className="mt-4 text-xs text-fg-2">嗨，我是小己！</p>
        <h1 className="mt-2 break-words text-title font-num text-ink">遇见自己，爱你老己</h1>
        <p className="mt-2 break-words text-sm text-fg-2">
          整理知识、面试准备、读书出 PPT，一个账号全部打通。
        </p>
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
          <Button
            data-testid="email-login"
            size="lg"
            className={`w-full ${focusRing}`}
            onClick={onEmailLogin}
          >
            邮箱登录
          </Button>
          <Button
            data-testid="wechat-login"
            size="lg"
            variant="secondary"
            className={`w-full ${focusRing}`}
            onClick={onWechat}
          >
            微信登录
            <span
              className="rounded-pill bg-orange-soft px-2 text-xs text-ink"
              data-copy-key="prep.coming_soon"
            >
              {t('prep.coming_soon')}
            </span>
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
        <footer className="mt-6 break-words text-xs text-fg-3">
          <a href="/help" className={`underline ${focusRing}`}>
            帮助
          </a>{' '}
          · 遇到问题？联系 mzpppplz@163.com
        </footer>
      </section>
      {open && (
        <EmailLoginDialog login={login} localTrial={localTrial} onClose={() => setOpen(false)} />
      )}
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
      className={`mt-4 flex min-h-11 items-center gap-2 text-xs text-fg-2 ${shake ? 'animate-shake' : ''}`}
    >
      <input
        type="checkbox"
        data-testid="terms"
        checked={agreed}
        className={focusRing}
        onChange={(e) => onChange(e.target.checked)}
        onKeyDown={(e) => {
          // 复选框的 Enter 默认不切换，在表单里还会提交。这里改成切换，并拦住提交。
          if (e.key !== 'Enter') return;
          e.preventDefault();
          onChange(!agreed);
        }}
      />
      <span>
        我已阅读并同意
        <a href="/terms" className={`text-primary ${focusRing}`}>
          《用户协议》
        </a>
        和
        <a href="/privacy" className={`text-primary ${focusRing}`}>
          《隐私政策》
        </a>
      </span>
    </label>
  );
}
