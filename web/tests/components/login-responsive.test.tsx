// @vitest-environment jsdom
/**
 * 真实布局的无横向滚动由 Playwright 在 360/375/390 视口验证（QA-3 / FE-7），本文件只做结构守护。
 * jsdom 不做布局，因此不断言 scrollWidth，只检查宽度 class，并在这三个 innerWidth 下走完登录。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { MOCK_OTP, authHandlers, mockAuth } from '@/mocks/fe-b-auth';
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

/** 固定宽度：任意值 w-[…] / min-w-[…]、w-96 及以上、以及除 min-w-0 以外的 min-w-*。 */
const FIXED_WIDTH = /\b(min-)?w-\[|\bw-(9[6-9]|\d{3,})\b|\bmin-w-(?!0\b)/;
const WIDTHS = [360, 375, 390] as const;

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

function assertShell() {
  const main = screen.getByRole('main');
  expect(main.className).toContain('w-full');
  expect(main.className).toContain('overflow-x-hidden');
  const card = main.querySelector('section');
  expect(card).toBeTruthy();
  expect(card?.className).toContain('w-full');
  expect(card?.className).toContain('max-w-md');
}

function assertNoFixedWidth() {
  for (const el of document.body.querySelectorAll('*')) {
    const cls = el.getAttribute('class') ?? '';
    expect(cls, `<${el.tagName.toLowerCase()} class="${cls}">`).not.toMatch(FIXED_WIDTH);
  }
}

beforeEach(() => {
  server.use(...authHandlers);
  mockAuth.reset();
  replace.mockReset();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});

describe('FE-2 P01 登录页窄屏', () => {
  for (const width of WIDTHS) {
    it(`AC-01-9 宽度 ${width}：登录页与邮箱弹层无固定宽度类，且能完成登录`, async () => {
      renderWithProviders(<LoginScreen />);
      setViewport(width);
      assertShell();
      assertNoFixedWidth();

      fireEvent.click(screen.getByTestId('terms'));
      fireEvent.click(screen.getByTestId('email-login'));
      await configReady();
      expect(screen.getByRole('dialog')).toBeTruthy();
      setViewport(width);
      assertShell();
      assertNoFixedWidth();

      fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
      await act(async () => {
        fireEvent.click(screen.getByTestId('send-code'));
      });
      await waitFor(() => expect(screen.getByTestId('send-code').textContent).toMatch(/s 后重发/));
      fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
      await act(async () => {
        fireEvent.click(screen.getByTestId('submit'));
      });
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/onboarding'));
    });
  }

  it('AC-01-9 宽度 360：点微信后内容下移，顶部留白用 pt-24', () => {
    renderWithProviders(<LoginScreen />);
    setViewport(360);
    const main = screen.getByRole('main');
    expect(main.className).toContain('pt-12');
    expect(main.getAttribute('data-toast-shift')).toBe('0');
    fireEvent.click(screen.getByTestId('wechat-login'));
    expect(main.getAttribute('data-toast-shift')).toBe('1');
    expect(main.className).toContain('pt-24');
    expect(main.className).toContain('justify-start');
    assertNoFixedWidth();
  });

  it('AC-02-0 宽度 375：邮箱为主按钮，微信为次按钮并带即将开放', () => {
    renderWithProviders(<LoginScreen />);
    setViewport(375);
    const email = screen.getByTestId('email-login');
    const wechat = screen.getByTestId('wechat-login');
    expect(email.className).toContain('bg-primary');
    expect(email.className).toContain('h-12');
    expect(email.className).toContain('w-full');
    expect(wechat.className).toContain('shadow-emboss-raised');
    expect(wechat.className).toContain('w-full');
    expect(wechat.textContent).toContain('即将开放');
    expect(screen.getByTestId('terms').closest('label')?.className).toContain('min-h-11');
    assertShell();
    assertNoFixedWidth();
  });
});
