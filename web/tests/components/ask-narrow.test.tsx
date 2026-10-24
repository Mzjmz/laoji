// @vitest-environment jsdom
/** FE-7 P08：问老己在窄屏占满主区，范围选择不撑开页面。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});
import { AskPanel } from '@/app/knowledge/_components/AskPanel';

beforeEach(() => {
  nav.pathname = '/knowledge';
  nav.reset();
});
afterEach(() => cleanup());

describe('FE-7 P08 问老己窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-08-8 宽度 ${width}：问老己无固定宽度，并显示免责声明`, async () => {
      setViewport(width);
      renderWithProviders(<AskPanel />);
      expect(await screen.findByRole('heading', { name: '问老己' })).toBeTruthy();
      assertNarrow(document.querySelector('[data-page="P08"]'));
      const scope = screen.getByRole('combobox', { name: '范围' });
      expect(scope.className).toContain('w-full');
      expect(scope.className).toContain('max-w-full');
      expect(screen.getByText('AI 生成，仅供参考')).toBeTruthy();
      expect(screen.getByRole('button', { name: '发送' }).className).toContain('min-h-11');
      assertNoFixedWidth();
    });
  }
});
