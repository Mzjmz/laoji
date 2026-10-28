// @vitest-environment jsdom
/** FE-7 P13 对话部分。PPT 四步面板不在本线。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
import { t } from '@/lib/i18n';

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
});
afterEach(() => cleanup());

describe('FE-7 P13 读书会话窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-11-3 宽度 ${width}：读书抽屉打开可见列表，关闭后主区可点`, async () => {
      setViewport(width);
      renderWithProviders(<ReadingScreen />);
      expect(await screen.findByText(t('reading.empty'))).toBeTruthy();
      const fold = screen.getByTestId('narrow-reading');
      expect(fold.getAttribute('data-narrow-fold')).toBe('1');
      expect(screen.queryByTestId('conv-list')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(within(fold).getByRole('button', { name: /^读书会话$/ }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByTestId('conv-list')).toBeTruthy();
      expect(dialog.textContent).toContain('新建读书会话');
      fireEvent.click(screen.getByTestId('dialog-overlay'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByTestId('conv-list')).toBeNull();
      const create = screen.getByRole('button', { name: '+ 新建读书会话' });
      expect(create.className).toContain('w-full');
      expect(create.hasAttribute('disabled')).toBe(false);
      fireEvent.click(create);
      expect(await screen.findByRole('heading', { name: '新建读书会话' })).toBeTruthy();
      assertNarrow(document.querySelector('[data-page="P13"]'));
      assertNoFixedWidth();
    });
  }
});
