// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { MOCK_OTP, authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import * as track from '@/lib/track';
import { renderWithProviders } from './render-with-providers';

/** 等 /config/public 返回（发码按钮可用）；弹层未打开时直接返回。 */
const configReady = () =>
  waitFor(() => {
    const b = screen.queryByTestId('send-code') as HTMLButtonElement | null;
    if (b) expect(b.disabled).toBe(false);
  });

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';

const requests: string[] = [];
beforeEach(() => {
  server.use(...authHandlers);
  mockAuth.reset();
  replace.mockReset();
  requests.length = 0;
  localStorage.clear();
  server.events.on('request:start', ({ request }) => {
    requests.push(new URL(request.url).pathname);
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});
const nonConfig = () =>
  requests.filter((p) => !p.endsWith('/config/public') && !p.endsWith('/events'));
const authPosts = () =>
  requests.filter((p) => p.endsWith('/auth/otp') || p.endsWith('/auth/verify'));

async function openAgreedDialog() {
  renderWithProviders(<LoginScreen />);
  fireEvent.click(screen.getByTestId('terms'));
  fireEvent.click(screen.getByTestId('email-login'));
  await configReady();
}

describe('FE-2 P01 登录页', () => {
  it('AC-01-1 未勾选协议点邮箱登录：提示 auth.terms_required，不开弹层、无请求', async () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('email-login'));
    await configReady();
    expect(screen.getByRole('alert').dataset.copyKey).toBe('auth.terms_required');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(nonConfig()).toEqual([]);
  });
  it('AC-02-1 勾选/未勾选点微信都只弹 auth.wechat_soon + 埋点，不弹协议提示、不发请求', async () => {
    const spy = vi.spyOn(track, 'track');
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('wechat-login'));
    expect(document.querySelector('[data-copy-key="auth.wechat_soon"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('wechat-login'));
    expect(spy.mock.calls.filter((c) => c[0] === 'wechat_login_placeholder_click')).toHaveLength(2);
    expect(nonConfig()).toEqual([]);
  });
  it('AC-02-0 邮箱为主按钮，微信为次按钮且带「即将开放」', () => {
    renderWithProviders(<LoginScreen />);
    expect(screen.getByTestId('email-login').className).toContain('bg-primary');
    expect(screen.getByTestId('wechat-login').textContent).toContain('即将开放');
  });
  it('AC-01-7 完整流程：发码 → 倒计时 → 新用户登录跳 /onboarding', async () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await configReady();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => expect(screen.getByTestId('send-code').textContent).toMatch(/s 后重发/));
    expect((screen.getByTestId('submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/onboarding'));
    expect(localStorage.length).toBe(0);
  });
  it('AC-01-10 白名单外：弹层正文显示 S25 auth.not_invited', async () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await configReady();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'outsider@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-cell="S25"]')?.getAttribute('data-copy-key')).toBe(
        'auth.not_invited',
      ),
    );
  });
  it('AC-01-6 验证码错误显示还可尝试 n 次', async () => {
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await configReady();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    fireEvent.change(screen.getByTestId('code'), { target: { value: '000000' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('验证码错误，还可尝试 4 次'),
    );
  });
  it('AC-01-6 连错作废：OTP_EXPIRED reason=invalidated 显示 auth.code_invalidated，重新获取会再次发码', async () => {
    server.use(
      http.post('*/auth/verify', () =>
        HttpResponse.json(
          {
            code: 'OTP_EXPIRED',
            message: 'x',
            details: { reason: 'invalidated' },
          },
          { status: 400 },
        ),
      ),
    );
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await configReady();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => expect(screen.getByTestId('send-code').textContent).toMatch(/s 后重发/));
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.getAttribute('data-copy-key')).toBe('auth.code_invalidated');
      expect(alert.textContent).toBe('验证码已失效，请重新获取');
    });
    const otpCount = () => requests.filter((p) => p.endsWith('/auth/otp')).length;
    const before = otpCount();
    expect(before).toBeGreaterThan(0);
    const send = screen.getByTestId('send-code') as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(send.textContent).toBe('重新获取');
    await act(async () => {
      fireEvent.click(send);
    });
    await waitFor(() => expect(otpCount()).toBe(before + 1));
  });

  it('S37 发码 ACCOUNT_DISABLED：显示 auth.account_disabled，发码和登录按钮置灰，再点不发请求', async () => {
    await openAgreedDialog();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'disabled@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => {
      const alert = document.querySelector('[data-copy-key="auth.account_disabled"]');
      expect(alert?.textContent).toBe(t('auth.account_disabled'));
      expect(alert?.closest('[data-cell="S37"]')).not.toBeNull();
    });
    const send = screen.getByTestId('send-code') as HTMLButtonElement;
    const submit = screen.getByTestId('submit') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(submit.disabled).toBe(true);
    const before = authPosts().length;
    expect(before).toBe(1);
    await act(async () => {
      fireEvent.click(send);
      fireEvent.click(submit);
    });
    expect(authPosts()).toHaveLength(before);
  });

  it('S37 校验 ACCOUNT_DISABLED：显示 auth.account_disabled，发码和登录按钮置灰，再点不发请求', async () => {
    await openAgreedDialog();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => expect(screen.getByTestId('send-code').textContent).toMatch(/s 后重发/));
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'disabled@example.com' } });
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => {
      const alert = document.querySelector('[data-copy-key="auth.account_disabled"]');
      expect(alert?.textContent).toBe(t('auth.account_disabled'));
      expect(alert?.closest('[data-cell="S37"]')).not.toBeNull();
    });
    const send = screen.getByTestId('send-code') as HTMLButtonElement;
    const submit = screen.getByTestId('submit') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(replace).not.toHaveBeenCalled();
    const before = authPosts().length;
    expect(before).toBe(2);
    await act(async () => {
      fireEvent.click(send);
      fireEvent.click(submit);
    });
    expect(authPosts()).toHaveLength(before);
  });

  it('服务端 TERMS_NOT_AGREED：请求已发出，显示 auth.terms_required 并抖动', async () => {
    server.use(
      http.post('*/auth/otp', () =>
        HttpResponse.json(
          { code: 'TERMS_NOT_AGREED', message: 'x', details: {}, request_id: 't56' },
          { status: 400 },
        ),
      ),
    );
    await openAgreedDialog();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => {
      const alert = document.querySelector('[role="dialog"] [data-copy-key="auth.terms_required"]');
      expect(alert?.textContent).toBe(t('auth.terms_required'));
    });
    const box = document.querySelector('[role="dialog"] [data-shake]');
    expect(box?.getAttribute('data-shake')).toBe('1');
    expect(box?.className).toContain('animate-shake');
    expect(requests.filter((p) => p.endsWith('/auth/otp'))).toHaveLength(1);
  });

  it('服务端校验 TERMS_NOT_AGREED：请求已发出，显示 auth.terms_required 并抖动', async () => {
    server.use(
      http.post('*/auth/verify', () =>
        HttpResponse.json(
          { code: 'TERMS_NOT_AGREED', message: 'x', details: {}, request_id: 't56' },
          { status: 400 },
        ),
      ),
    );
    await openAgreedDialog();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => expect(screen.getByTestId('send-code').textContent).toMatch(/s 后重发/));
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => {
      const alert = document.querySelector('[role="dialog"] [data-copy-key="auth.terms_required"]');
      expect(alert?.textContent).toBe(t('auth.terms_required'));
    });
    const box = document.querySelector('[role="dialog"] [data-shake]');
    expect(box?.getAttribute('data-shake')).toBe('1');
    expect(box?.className).toContain('animate-shake');
    expect(requests.filter((p) => p.endsWith('/auth/verify'))).toHaveLength(1);
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('FE-2 P03 引导页', () => {
  it('AC-03-3 卡面数字来自模板（8/7/7）', () => {
    renderWithProviders(<OnboardingScreen />);
    const txt = ['bigdata', 'data_dev', 'dw'].map(
      (k) => document.querySelector(`[data-role-key="${k}"]`)?.textContent,
    );
    expect(txt[0]).toContain('8 个默认分类');
    expect(txt[1]).toContain('7 个默认分类');
    expect(txt[2]).toContain('7 个默认分类');
  });
  it('AC-03-4 未选：主按钮置灰并提示 onboarding.need_role（S28）', () => {
    renderWithProviders(<OnboardingScreen />);
    expect((screen.getByTestId('onboarding-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-cell="S28"]')).not.toBeNull();
  });
});

describe('FE-2 P02 /config/public 门禁（条款版本只用服务端值）', () => {
  const cfg = (terms_version: string) => ({
    terms_version,
    wechat_login_enabled: false,
    org_name: '老吉',
  });
  const openDialog = () => {
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
  };

  it('加载中：发码与登录按钮禁用并显示加载状态，不发请求', async () => {
    server.use(
      http.get('*/config/public', async () => {
        await delay('infinite');
        return HttpResponse.json(cfg('x'));
      }),
    );
    renderWithProviders(<LoginScreen />);
    openDialog();
    const btn = screen.getByTestId('send-code') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe(COPY['common.loading']);
    expect(btn.getAttribute('data-copy-key')).toBe('common.loading');
    expect((screen.getByTestId('submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(btn);
    expect(nonConfig()).toEqual([]);
  });

  it('失败 → 错误提示与重试入口；重试成功后可发码，且带服务端版本', async () => {
    let calls = 0;
    server.use(
      http.get('*/config/public', () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 })
          : HttpResponse.json(cfg('tv-2026-10'));
      }),
    );
    const bodies: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.url.endsWith('/auth/otp')) bodies.push(await request.clone().json());
    });
    renderWithProviders(<LoginScreen />);
    openDialog();
    await screen.findByTestId('config-error');
    const copy = document.querySelector('[data-copy-key="config.load_failed"]');
    expect(copy?.textContent).toBe(t('config.load_failed'));
    expect(screen.getByTestId('config-error').textContent).toContain(t('config.load_failed'));
    expect((screen.getByTestId('send-code') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('config-retry'));
    await configReady();
    expect(screen.queryByTestId('config-error')).toBeNull();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ agreed_terms_version: 'tv-2026-10' });
  });

  it('登录 verify 也用服务端版本，不出现 v1 兜底', async () => {
    server.use(http.get('*/config/public', () => HttpResponse.json(cfg('tv-srv'))));
    const bodies: Record<string, unknown>[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && /\/auth\/(otp|verify)$/.test(request.url))
        bodies.push(await request.clone().json());
    });
    renderWithProviders(<LoginScreen />);
    openDialog();
    await configReady();
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies.map((b) => b.agreed_terms_version)).toEqual(['tv-srv', 'tv-srv']);
  });
});
