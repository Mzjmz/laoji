// @vitest-environment jsdom
/**
 * UX93-03：设置页子导航和内容卡成组居中，额度卡不再套外卡。
 * /settings、/settings/export、/settings/legal、/settings/about 直接渲染，不跳走。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import SettingsAboutPage from '@/app/settings/about/page';
import SettingsExportPage from '@/app/settings/export/page';
import SettingsLayout from '@/app/settings/layout';
import SettingsLegalPage from '@/app/settings/legal/page';
import SettingsPage from '@/app/settings/page';
import { QuotaCard } from '@/components/settings/QuotaCard';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({
  path: '/settings',
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => nav.path,
  useParams: () => ({}),
  useRouter: () => ({
    push: nav.push,
    replace: nav.replace,
    refresh: nav.refresh,
    prefetch: () => undefined,
  }),
  redirect: (href: string) => {
    throw new Error(`redirect ${href}`);
  },
}));

const QUOTA_KEYS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
] as const;

const ROUTES = [
  { path: '/settings', page: <SettingsPage />, heading: '账号' },
  { path: '/settings/export', page: <SettingsExportPage />, heading: '数据导出' },
  { path: '/settings/legal', page: <SettingsLegalPage />, heading: '协议与隐私' },
  { path: '/settings/about', page: <SettingsAboutPage />, heading: '关于老己' },
] as const;

function cluster() {
  const node = screen.getByRole('navigation', { name: '设置' }).parentElement;
  if (!node) throw new Error('settings cluster missing');
  return node;
}

function contentCard() {
  const card = cluster().querySelector('[class*="max-w-"]');
  if (!card) throw new Error('settings card missing');
  return card;
}

afterEach(() => {
  cleanup();
  nav.path = '/settings';
  nav.push.mockClear();
  nav.replace.mockClear();
  nav.refresh.mockClear();
});

describe('UX93-03 设置页形态', () => {
  it('顶栏是设置且没有配额芯片，子导航和内容卡居中', () => {
    renderWithProviders(
      <SettingsLayout>
        <p>正文</p>
      </SettingsLayout>,
    );
    const header = screen.getByTestId('shell-title').closest('header');
    expect(screen.getByTestId('shell-title').textContent).toBe('设置');
    expect(header?.querySelector('[data-quota]')).toBeNull();
    const side = screen.getByRole('navigation', { name: '主导航' });
    for (const link of within(side).getAllByRole('link')) {
      expect(link.getAttribute('aria-current')).toBeNull();
    }
    expect(cluster().className).toContain('mx-auto');
    expect(cluster().className).toContain('gap-6');
    expect(cluster().className).toContain('flex-col');
    expect(cluster().className).toContain('lg:flex-row');
    expect(cluster().className).toContain('lg:justify-center');
    expect(cluster().getAttribute('style') ?? '').not.toContain('--chat-col');
    expect(contentCard().className).toContain('max-w-[var(--chat-col)]');
    expect(contentCard().className).toContain('lg:w-[var(--chat-col)]');
  });

  it('额度卡根节点没有外层卡片，六项额度仍在', () => {
    renderWithProviders(
      <QuotaCard
        items={QUOTA_KEYS.map((key) => ({
          key,
          limit: 10,
          used: 1,
          reserved: 0,
          remaining: 9,
          warn80: false,
        }))}
      />,
    );
    const region = screen.getByRole('region', { name: '今日剩余额度' });
    expect(region.className).not.toContain('shadow-card');
    expect(region.className).not.toContain('bg-card');
    expect(region.className).not.toContain('p-6');
    expect(
      [...region.querySelectorAll('[data-quota-row]')].map((row) =>
        row.getAttribute('data-quota-row'),
      ),
    ).toEqual([...QUOTA_KEYS]);
    expect(within(region).getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
  });

  it('四个设置路由直接打开，不跳走', async () => {
    for (const route of ROUTES) {
      cleanup();
      nav.path = route.path;
      nav.push.mockClear();
      nav.replace.mockClear();
      renderWithProviders(<SettingsLayout>{route.page}</SettingsLayout>);
      expect(await screen.findByRole('heading', { name: route.heading })).toBeTruthy();
      expect(screen.getByTestId('shell-title').textContent).toBe('设置');
      const header = screen.getByTestId('shell-title').closest('header');
      expect(header?.querySelector('[data-quota]')).toBeNull();
      expect(nav.push).not.toHaveBeenCalled();
      expect(nav.replace).not.toHaveBeenCalled();
      const current = within(screen.getByRole('navigation', { name: '设置' })).getByRole('link', {
        current: 'page',
      });
      expect(current.getAttribute('href')).toBe(route.path);
      if (route.path === '/settings') {
        expect(screen.getByTestId('settings-logout')).toBeTruthy();
        expect(document.querySelector('[data-copy-key="profile.delete_by_email"]')).toBeTruthy();
      }
      if (route.path === '/settings/about') {
        expect(document.body.textContent ?? '').not.toContain('EMBEDDING_PROVIDER=mock');
      }
    }
  });
});
