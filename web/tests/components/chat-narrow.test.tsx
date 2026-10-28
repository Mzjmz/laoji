// @vitest-environment jsdom
/** FE-7 P12：窄屏会话列表收进抽屉，空态例句换行。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { t } from '@/lib/i18n';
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
import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});
afterEach(() => cleanup());

describe('FE-7 P12 对话窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-10-4 宽度 ${width}：会话抽屉打开可见列表，关闭后主区可点`, async () => {
      setViewport(width);
      renderWithProviders(
        <ChatShell>
          <ChatThread />
        </ChatShell>,
      );
      expect(await screen.findByText('想聊点什么？')).toBeTruthy();
      const fold = screen.getByTestId('narrow-conv');
      expect(fold.getAttribute('data-narrow-fold')).toBe('1');
      expect(screen.queryByTestId('conv-list')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(within(fold).getByRole('button', { name: /^会话$/ }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByTestId('conv-list')).toBeTruthy();
      expect(dialog.textContent).toContain('新建对话');
      fireEvent.click(screen.getByTestId('dialog-overlay'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByTestId('conv-list')).toBeNull();
      const example = screen.getByRole('button', { name: t('chat.example_1') });
      expect(example.className).toContain('w-full');
      expect(example.className).toContain('whitespace-normal');
      expect(example.className).toContain('min-h-11');
      expect(example.hasAttribute('disabled')).toBe(false);
      const cite = screen.getByRole('checkbox', { name: '引用知识库' });
      fireEvent.click(cite);
      expect((cite as HTMLInputElement).checked).toBe(true);
      expect(screen.queryByTestId('dialog-overlay')).toBeNull();
      assertNarrow(document.querySelector('[data-page="P12"]'));
      assertNoFixedWidth();
    });
  }
});
