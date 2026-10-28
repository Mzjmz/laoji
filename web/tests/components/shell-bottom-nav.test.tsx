// @vitest-environment jsdom
/** 底部导航触控：每项至少 44px，当前项 aria-current 仍是 page。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({ path: '/knowledge' }));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, NAV } from '@/components/shell/AppShell';

afterEach(() => {
  cleanup();
  nav.path = '/knowledge';
});

function renderShell() {
  renderWithProviders(
    <AppShell showAccount={false}>
      <p>主区</p>
    </AppShell>,
  );
  return screen.getByRole('navigation', { name: '底部导航' });
}

describe('底部导航触控', () => {
  it('PRD §2 底部导航每项触控至少 44px（min-h-11 min-w-11）', () => {
    const bottom = renderShell();
    const links = within(bottom).getAllByRole('link');
    expect(links.map((el) => el.textContent)).toEqual(NAV.map((n) => n.label));
    for (const link of links) {
      expect(link.className).toContain('min-h-11');
      expect(link.className).toContain('min-w-11');
      expect(link.className).toContain('inline-flex');
    }
  });

  it('PRD §2 底部导航当前项 aria-current 仍为 page，其余项不标当前', () => {
    nav.path = '/reading';
    const bottom = renderShell();
    expect(within(bottom).getByRole('link', { name: '读书' }).getAttribute('aria-current')).toBe(
      'page',
    );
    for (const label of ['知识库', '对话', '面试准备', '设置']) {
      expect(within(bottom).getByRole('link', { name: label }).getAttribute('aria-current')).toBe(
        null,
      );
    }
  });

  it('PRD §2 底部导航前缀路径仍只标中匹配项', () => {
    nav.path = '/knowledge/search';
    const bottom = renderShell();
    expect(within(bottom).getByRole('link', { name: '知识库' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(within(bottom).getByRole('link', { name: '对话' }).getAttribute('aria-current')).toBe(
      null,
    );
    const current = within(bottom).getByRole('link', { name: '知识库' });
    expect(current.className).toContain('min-h-11');
    expect(current.className).toContain('min-w-11');
  });
});
