// @vitest-environment jsdom
/** FE-7 P13 对话部分。PPT 四步面板不在本线。 */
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
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
});
afterEach(() => cleanup());

describe('FE-7 P13 读书会话窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-11-3 宽度 ${width}：读书会话列表折叠，空态无固定宽度`, async () => {
      setViewport(width);
      renderWithProviders(<ReadingScreen />);
      expect(await screen.findByText('还没有读书会话')).toBeTruthy();
      const fold = screen.getByTestId('narrow-reading');
      expect(fold.getAttribute('data-narrow-fold')).toBe('1');
      expect(fold.textContent).toContain('新建读书会话');
      expect(screen.getAllByTestId('conv-list')).toHaveLength(1);
      assertNarrow(document.querySelector('[data-page="P13"]'));
      const creates = screen.getAllByRole('button', { name: /新建读书会话/ });
      expect(creates.length).toBeGreaterThan(0);
      for (const create of creates) expect(create.className).toContain('w-full');
      assertNoFixedWidth();
    });
  }
});
