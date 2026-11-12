// @vitest-environment jsdom
/**
 * UX90-02a：发送即清空、失败不写回、赞踩图标、失败或已停止一处重试 + common.no_charge。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { clearHiddenMemory } from '@/lib/chat/api';
import { clearUserStoppedIds } from '@/app/chat/_components/turn';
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

function renderChat() {
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function composer() {
  return screen.getByTestId('composer') as HTMLTextAreaElement;
}

function send(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

function holdNextPost() {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let armed = false;
  server.use(
    http.post(MSG, async () => {
      if (!armed) return undefined;
      await gate;
      return undefined;
    }),
  );
  return {
    arm() {
      armed = true;
    },
    release,
  };
}

function thumb(name: '有帮助' | '没有帮助', root: ParentNode = document) {
  const found = within(root as HTMLElement).getByRole('button', { name });
  return found;
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(HIDDEN);
  clearHiddenMemory();
  clearUserStoppedIds();
  nav.reset();
});

describe('UX90-02a 对话发送、赞踩与失败文案', () => {
  it('发送后输入框为空并出现用户气泡，生成中赞踩禁用', async () => {
    const hold = holdNextPost();
    renderChat();
    await screen.findByText('想聊点什么？');
    hold.arm();
    send('立刻发出的一句');
    await waitFor(() => {
      expect(composer().value).toBe('');
      const pending = document.querySelector('[data-role="user"][data-status="pending"]');
      expect(pending?.textContent).toContain('立刻发出的一句');
    });
    const pendingFeedback = screen.getByTestId('feedback-pending');
    expect(thumb('有帮助', pendingFeedback).hasAttribute('disabled')).toBe(true);
    expect(thumb('没有帮助', pendingFeedback).hasAttribute('disabled')).toBe(true);
    expect(thumb('有帮助', pendingFeedback).getAttribute('aria-label')).toBe(
      COPY['qa.feedback_up'],
    );
    expect(thumb('没有帮助', pendingFeedback).getAttribute('aria-label')).toBe(
      COPY['qa.feedback_down'],
    );
    expect(thumb('有帮助', pendingFeedback).textContent ?? '').not.toMatch(/赞|踩/);
    hold.release();
    await waitFor(() => {
      expect(screen.queryByTestId('feedback-pending')).toBeNull();
      expect(screen.getByRole('button', { name: '有帮助' }).hasAttribute('disabled')).toBe(false);
    });
    const up = screen.getByRole('button', { name: '有帮助' });
    const down = screen.getByRole('button', { name: '没有帮助' });
    expect(up.tagName).toBe('BUTTON');
    expect(up.hasAttribute('disabled')).toBe(false);
    expect(up.getAttribute('aria-pressed')).toBe('false');
    expect(up.textContent ?? '').not.toMatch(/赞|踩/);
    expect(up.querySelector('svg')).toBeTruthy();
    expect(up.className).toContain('text-fg-2');
    expect(up.className).toContain('hover:bg-muted');
    fireEvent.click(up);
    await waitFor(() => expect(up.getAttribute('aria-pressed')).toBe('true'));
    expect(up.className).toContain('bg-green-soft');
    expect(up.className).toContain('text-green-deep');
    expect(down.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(up);
    await waitFor(() => expect(up.getAttribute('aria-pressed')).toBe('false'));
    fireEvent.click(down);
    await waitFor(() => expect(down.getAttribute('aria-pressed')).toBe('true'));
    expect(down.className).toContain('bg-pink-soft');
    expect(down.className).toContain('text-pink-deep');
    expect(up.getAttribute('aria-pressed')).toBe('false');
    expect(composer().value).toBe('');
  });

  it('再生成时已完成的赞保持可点，本轮赞踩禁用', async () => {
    const hold = holdNextPost();
    renderChat();
    await screen.findByText('想聊点什么？');
    send('第一句');
    await waitFor(() => {
      expect(screen.queryByTestId('feedback-pending')).toBeNull();
      expect(screen.getByRole('button', { name: '有帮助' }).hasAttribute('disabled')).toBe(false);
    });
    const up = screen.getByRole('button', { name: '有帮助' });
    fireEvent.click(up);
    await waitFor(() => expect(up.getAttribute('aria-pressed')).toBe('true'));
    hold.arm();
    send('第二句');
    await waitFor(() => expect(screen.getByTestId('feedback-pending')).toBeTruthy());
    expect(composer().value).toBe('');
    const pending = screen.getByTestId('feedback-pending');
    expect(thumb('有帮助', pending).hasAttribute('disabled')).toBe(true);
    expect(thumb('没有帮助', pending).hasAttribute('disabled')).toBe(true);
    const done = document.querySelector('article[data-role="assistant"]') as HTMLElement;
    expect(thumb('有帮助', done).hasAttribute('disabled')).toBe(false);
    expect(thumb('有帮助', done).getAttribute('aria-pressed')).toBe('true');
    hold.release();
  });

  it('失败后输入框仍为空，气泡留下，只有一处重试和 common.no_charge', async () => {
    server.use(http.post(MSG, () => err(504, 'AI_TIMEOUT')));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('这句会超时');
    await screen.findByRole('button', { name: '重试' });
    expect(composer().value).toBe('');
    expect(document.querySelector('[data-role="user"]')?.textContent).toContain('这句会超时');
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(document.querySelectorAll('[data-copy-key="common.no_charge"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="common.no_charge"]')?.textContent).toBe(
      COPY['common.no_charge'],
    );
  });

  it('中断主句仍是 qa.interrupted，不另拼不计次数，并有一处 common.no_charge', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    mockChat.arm({ scenario: 'interrupt' });
    send('这句会被中断');
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="qa.interrupted"]')?.textContent).toBe(
        COPY['qa.interrupted'],
      );
    });
    const main = document.querySelector('[data-copy-key="qa.interrupted"]');
    expect(main?.textContent?.match(/不计次数/g)).toEqual(['不计次数']);
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(document.querySelectorAll('[data-copy-key="common.no_charge"]')).toHaveLength(1);
    expect(composer().value).toBe('');
  });

  it('点停止后主句是 common.stopped，刷新后仍是这句', async () => {
    const seen: { signal?: AbortSignal } = {};
    server.use(
      http.post(MSG, ({ params, request }) => {
        seen.signal = request.signal;
        const convId = String(params.conversationId);
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"半句"}\n\n'));
            request.signal.addEventListener(
              'abort',
              () => {
                const at = new Date().toISOString();
                const row = mockChat.state.messages;
                row.push(
                  {
                    id: crypto.randomUUID(),
                    conversation_id: convId,
                    role: 'user',
                    content: '停一下',
                    status: 'ok',
                    created_at: at,
                  } as (typeof row)[number],
                  {
                    id: crypto.randomUUID(),
                    conversation_id: convId,
                    role: 'assistant',
                    content: '半句',
                    status: 'interrupted',
                    created_at: at,
                  } as (typeof row)[number],
                );
                ctrl.error(request.signal.reason);
              },
              { once: true },
            );
          },
        });
        return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(seen.signal?.aborted).toBe(true));
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="common.stopped"]')?.textContent).toBe(
        COPY['common.stopped'],
      );
    });
    expect(document.querySelector('[data-copy-key="qa.interrupted"]')).toBeNull();
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(document.querySelectorAll('[data-copy-key="common.no_charge"]')).toHaveLength(1);
    expect(composer().value).toBe('');
    cleanup();
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="common.stopped"]')?.textContent).toBe(
        COPY['common.stopped'],
      );
    });
    expect(document.querySelector('[data-copy-key="qa.interrupted"]')).toBeNull();
  });
});
