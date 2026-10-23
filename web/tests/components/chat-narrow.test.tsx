// @vitest-environment jsdom
/** FE-7 P12：窄屏会话列表折进主区，空态例句换行。 */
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
import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});
afterEach(() => cleanup());

describe('FE-7 P12 对话窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-10-4 宽度 ${width}：会话列表折叠，空态无固定宽度`, async () => {
      setViewport(width);
      renderWithProviders(
        <ChatShell>
          <ChatThread />
        </ChatShell>,
      );
      expect(await screen.findByText('想聊点什么？')).toBeTruthy();
      const fold = screen.getByTestId('narrow-conv');
      expect(fold.getAttribute('data-narrow-fold')).toBe('1');
      expect(fold.textContent).toContain('新建对话');
      expect(screen.getAllByTestId('conv-list')).toHaveLength(1);
      assertNarrow(document.querySelector('[data-page="P12"]'));
      const example = screen.getByRole('button', { name: '怎么准备大数据面试的项目题' });
      expect(example.className).toContain('w-full');
      expect(example.className).toContain('whitespace-normal');
      expect(example.className).toContain('min-h-11');
      assertNoFixedWidth();
    });
  }
});
