// @vitest-environment jsdom
/** A11Y-04：赞踩触控 44px、选中态 hover、「重试」走 common.retry。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { clearHiddenMemory } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { mockChat } from '@/mocks/fe-b-chat';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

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

const HIDDEN = 'fx-chat-hidden-conv';
const MSG = '*/api/v1/conversations/:conversationId/messages';
const RETRY = t('common.retry');

function renderChat() {
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function send(text: string) {
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

function classes(el: Element) {
  return el.className.split(/\s+/);
}

function expectRetry(root: ParentNode) {
  const button = within(root as HTMLElement).getByRole('button', { name: RETRY });
  expect(button.textContent).toBe(RETRY);
  expect(button.getAttribute('data-copy-key')).toBe('common.retry');
  expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(1);
  return button;
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(HIDDEN);
  clearHiddenMemory();
  nav.reset();
});

describe('A11Y-04 赞踩与重试文案', () => {
  it('赞踩触控区是 min-h-11 min-w-11，图标仍是 16，选中态带 hover', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    send('帮我看这段经历');
    await waitFor(() => {
      expect(screen.queryByTestId('feedback-pending')).toBeNull();
      expect(
        screen.getByRole('button', { name: t('qa.feedback_up') }).hasAttribute('disabled'),
      ).toBe(false);
    });
    const up = screen.getByRole('button', { name: t('qa.feedback_up') });
    const down = screen.getByRole('button', { name: t('qa.feedback_down') });
    for (const button of [up, down]) {
      expect(classes(button)).toEqual(expect.arrayContaining(['min-h-11', 'min-w-11']));
      for (const name of ['h-8', 'w-8', 'min-h-8', 'min-w-8']) {
        expect(classes(button)).not.toContain(name);
      }
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
      expect(button.querySelector('svg')?.getAttribute('height')).toBe('16');
    }
    fireEvent.click(up);
    await waitFor(() => expect(up.getAttribute('aria-pressed')).toBe('true'));
    expect(classes(up)).toEqual(
      expect.arrayContaining(['bg-green-soft', 'hover:border-green-deep', 'hover:brightness-95']),
    );
    fireEvent.click(down);
    await waitFor(() => expect(down.getAttribute('aria-pressed')).toBe('true'));
    expect(up.getAttribute('aria-pressed')).toBe('false');
    expect(classes(down)).toEqual(
      expect.arrayContaining(['bg-pink-soft', 'hover:border-pink-deep', 'hover:brightness-95']),
    );
    expect(classes(up)).not.toContain('hover:brightness-95');
  });

  it('超时失败的乐观气泡重试按钮名称来自 common.retry', async () => {
    server.use(http.post(MSG, () => err(504, 'AI_TIMEOUT')));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('这句会超时');
    const pending = await waitFor(() => {
      const node = document.querySelector('[data-pending="user"][data-status="failed"]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expectRetry(pending);
  });

  it('失败回答气泡里的重试按钮名称来自 common.retry', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    mockChat.arm({ scenario: 'upstream' });
    send('上游失败这句话');
    const article = await waitFor(() => {
      const node = document.querySelector('article[data-role="assistant"][data-status="failed"]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expectRetry(article);
  });

  it('熔断重试按钮名称来自 common.retry', async () => {
    server.use(http.post(MSG, () => err(503, 'AI_CIRCUIT_OPEN')));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('熔断这一句');
    const box = await waitFor(() => {
      const node = document.querySelector('[data-cell="S35"]');
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expectRetry(box);
  });
});
