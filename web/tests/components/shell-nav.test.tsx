// @vitest-environment jsdom
/** UX90-01：四项导航、设置在用户菜单、折叠刷新仍在、顶栏标题和一枚数字配额。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithProviders } from './render-with-providers';
import { setViewport } from '../narrow';

const nav = vi.hoisted(() => ({ path: '/chat' }));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, NAV, NAV_STORAGE_KEY } from '@/components/shell/AppShell';

afterEach(() => {
  cleanup();
  nav.path = '/chat';
  window.localStorage.removeItem(NAV_STORAGE_KEY);
  setViewport(1440);
});

function renderShell(title = '对话') {
  renderWithProviders(
    <AppShell showAccount={false} title={title} quotaKeys={['qa_daily']} quotaTestId="shell-quota">
      <p>主区</p>
    </AppShell>,
  );
}

describe('UX90-01 全局壳', () => {
  it('主导航和底栏只有四项，没有设置', () => {
    setViewport(1440);
    renderShell();
    const side = screen.getByRole('navigation', { name: '主导航' });
    for (const item of NAV) {
      expect(within(side).getByRole('link', { name: item.label })).toBeTruthy();
    }
    expect(within(side).getAllByRole('link')).toHaveLength(NAV.length + 1);
    expect(within(side).queryByRole('link', { name: '设置' })).toBeNull();
    const bottom = screen.getByRole('navigation', { name: '底部导航' });
    expect(within(bottom).getAllByRole('link').map((el) => el.textContent)).toEqual(
      NAV.map((item) => item.label),
    );
    expect(within(bottom).queryByRole('link', { name: '设置' })).toBeNull();
  });

  it('用户菜单进入设置；设置路径下左侧没有当前项', () => {
    setViewport(1440);
    renderShell();
    fireEvent.click(screen.getByTestId('user-menu'));
    const settings = screen.getByTestId('user-menu-settings');
    expect(settings.getAttribute('href')).toBe('/settings');
    expect(settings.textContent).toBe('设置');
    expect(screen.getByTestId('user-menu-panel').className).toContain('z-[var(--z-menu)]');
    cleanup();
    nav.path = '/settings';
    renderShell('设置');
    const side = screen.getByRole('navigation', { name: '主导航' });
    expect(within(side).queryByRole('link', { name: '设置' })).toBeNull();
    for (const link of within(side).getAllByRole('link')) {
      expect(link.getAttribute('aria-current')).toBeNull();
    }
  });

  it('折叠记入 localStorage，重新挂载后仍收起', () => {
    setViewport(1440);
    renderShell();
    const side = screen.getByTestId('shell-nav');
    expect(side.getAttribute('data-collapsed')).toBe('0');
    expect(side.className).toContain('w-58');
    const toggle = screen.getByTestId('nav-collapse');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(window.localStorage.getItem(NAV_STORAGE_KEY)).toBe('collapsed');
    expect(side.getAttribute('data-collapsed')).toBe('1');
    expect(side.style.width).toBe('var(--shell-nav-collapsed)');
    cleanup();
    renderShell();
    expect(screen.getByTestId('shell-nav').getAttribute('data-collapsed')).toBe('1');
    expect(screen.getByTestId('nav-collapse').getAttribute('aria-expanded')).toBe('false');
  });

  it('360 且没有记录时默认收起，侧栏与底栏不同时用显示类', () => {
    window.localStorage.removeItem(NAV_STORAGE_KEY);
    setViewport(360);
    renderShell();
    const side = screen.getByTestId('shell-nav');
    expect(side.getAttribute('data-collapsed')).toBe('1');
    expect(side.className).toContain('hidden');
    expect(side.className).toContain('md:flex');
    expect(screen.getByRole('navigation', { name: '底部导航' }).className).toContain('md:hidden');
  });

  it('顶栏有标题和一枚数字配额，生成中仍是数字', async () => {
    setViewport(1440);
    renderShell('对话');
    expect(screen.getByTestId('shell-title').textContent).toBe('对话');
    const badge = await screen.findByText(/问答 今日剩余 \d+\/\d+/);
    expect(badge.getAttribute('data-quota')).toBe('qa_daily');
    const slot = screen.getByTestId('shell-quota');
    expect(slot.querySelectorAll('[data-quota]')).toHaveLength(1);
    expect(slot.textContent ?? '').not.toContain('生成中');
    const header = screen.getByTestId('shell-title').closest('header');
    expect(header?.className).toContain('min-h-[var(--shell-header-height)]');
    expect(header?.className ?? '').not.toContain('shadow-card');
  });
});
