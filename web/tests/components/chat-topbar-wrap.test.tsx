// @vitest-environment jsdom
/**
 * Q14-09：对话顶栏在 360/375/390 可换行。
 * jsdom 不做布局，不断言 scrollWidth，只锁 min-w-0 / flex-wrap，避免长额度文案撑出横向滚动。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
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

const LONG_REMAINING = 9007199254740991;

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});
afterEach(() => cleanup());

function renderChat() {
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function expectWrap(el: Element | null | undefined) {
  const cls = el?.getAttribute('class') ?? '';
  expect(cls).toContain('min-w-0');
  expect(cls).toContain('flex-wrap');
  expect(cls).toContain('max-w-full');
  expect(cls).toContain('whitespace-normal');
  expect(cls).toContain('break-words');
  expect(cls).not.toContain('whitespace-nowrap');
}

describe('Q14-09 对话顶栏窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-01-9 宽度 ${width}：对话顶栏可换行且无固定宽度，P12 剩余次数在输入框旁`, async () => {
      setViewport(width);
      renderChat();
      expect(await screen.findByText('想聊点什么？')).toBeTruthy();
      await screen.findAllByText(/今日剩余/);

      const bar = screen.getByTestId('chat-topbar');
      expect(bar.className).toContain('min-w-0');
      expect(bar.className).toContain('flex-wrap');
      const header = bar.closest('header');
      expect(header?.className).toContain('min-w-0');
      expect(header?.className).toContain('flex-wrap');
      expect(header?.className ?? '').not.toMatch(/(?:^|\s)h-16(?:\s|$)/);
      const slot = bar.parentElement;
      expect(slot?.className).toContain('min-w-0');
      expect(slot?.className).toContain('flex-wrap');
      expectWrap(bar.querySelector('[data-quota="qa_daily"]'));

      const row = screen.getByTestId('composer').closest('[data-testid="p12-input-row"]');
      expect(row?.className).toContain('min-w-0');
      expect(row?.className).toContain('flex-wrap');
      const beside = row?.querySelector('[data-quota="qa_daily"]');
      expect(beside?.textContent).toMatch(/今日剩余/);
      expectWrap(beside ?? null);
      assertNarrow(document.querySelector('[data-page="P12"]'));
      assertNoFixedWidth();
    });
  }

  it('AC-01-9 长额度文案留在可换行顶栏内，不引入固定宽度', async () => {
    server.use(
      http.get('*/api/v1/quota', () =>
        HttpResponse.json({
          date: '2026-10-28',
          reset_at: '2026-10-28T16:00:00Z',
          items: [
            {
              key: 'qa_daily',
              used: 0,
              reserved: 0,
              limit: LONG_REMAINING,
              remaining: LONG_REMAINING,
              warn80: false,
            },
          ],
        }),
      ),
    );
    setViewport(360);
    renderChat();
    const text = `问答 今日剩余 ${LONG_REMAINING}/${LONG_REMAINING}`;
    const badges = await screen.findAllByText(text);
    expect(badges.length).toBeGreaterThanOrEqual(2);
    expect(text.length).toBeGreaterThan(24);
    const top = badges.find((el) => el.closest('[data-testid="chat-topbar"]'));
    const beside = badges.find((el) => el.closest('[data-testid="p12-input-row"]'));
    expect(top).toBeTruthy();
    expect(beside).toBeTruthy();
    const bar = top?.closest('[data-testid="chat-topbar"]');
    expect(bar?.className).toContain('min-w-0');
    expect(bar?.className).toContain('flex-wrap');
    expectWrap(top ?? null);
    expectWrap(beside ?? null);
    expect(screen.getByTestId('composer')).toBeTruthy();
    assertNoFixedWidth();
  });
});
