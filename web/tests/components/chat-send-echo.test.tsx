// @vitest-environment jsdom
/**
 * FX-chat-send-echo：发送当下输入框立刻清空，右侧立刻出现用户气泡。
 * 回答回来之前就断言；刷新后这一问一答仍在。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { clearHiddenMemory } from '@/lib/chat/api';
import { mockChat } from '@/mocks/fe-b-chat';
import { server } from '@/mocks/node';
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
const ANSWER = '这是通用对话，不引用知识库条目。';

function renderChat(qs = '') {
  nav.pathname = '/chat';
  nav.reset(qs);
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function composer() {
  return screen.getByTestId('composer') as HTMLTextAreaElement;
}

function assistants() {
  return [...document.querySelectorAll('[data-role="assistant"]')];
}

/** 下一次发送停在 POST messages，放行后仍走原 mock。 */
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

function send(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

function refresh() {
  const id = mockChat.state.convs.find((c) => !c.deleted)?.id ?? '';
  expect(id).not.toBe('');
  cleanup();
  renderChat(`c=${id}`);
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(HIDDEN);
  clearHiddenMemory();
  nav.reset();
});

describe('FX-chat-send-echo 发送立刻回显', () => {
  it('新会话首句：发送后立刻清空并出现用户气泡，刷新后问答还在', async () => {
    const hold = holdNextPost();
    renderChat();
    await screen.findByText('想聊点什么？');
    hold.arm();
    send('新会话的第一句');
    await waitFor(() => {
      expect(composer().value).toBe('');
      const pending = document.querySelector('[data-role="user"][data-status="pending"]');
      expect(pending?.textContent).toContain('新会话的第一句');
      expect(pending?.className).toContain('ml-auto');
    });
    expect(assistants()).toHaveLength(0);
    expect(document.body.textContent).not.toContain(ANSWER);
    hold.release();
    await waitFor(() => expect(assistants()).toHaveLength(1));
    expect(assistants()[0]?.textContent).toContain(ANSWER);
    expect(document.body.textContent).toContain('新会话的第一句');
    refresh();
    expect(await screen.findByText('新会话的第一句')).toBeTruthy();
    expect((await screen.findAllByText(ANSWER)).length).toBeGreaterThanOrEqual(1);
    expect(document.querySelector('[data-status="pending"]')).toBeNull();
    expect(composer().value).toBe('');
  });

  it('已有会话第 N 句：发送后立刻清空并出现用户气泡，刷新后该轮还在', async () => {
    const hold = holdNextPost();
    renderChat();
    await screen.findByText('想聊点什么？');
    send('已有会话的第一句');
    await waitFor(() => expect(assistants()).toHaveLength(1));
    hold.arm();
    send('已有会话的第二句');
    await waitFor(() => {
      expect(composer().value).toBe('');
      const pending = document.querySelector('[data-role="user"][data-status="pending"]');
      expect(pending?.textContent).toContain('已有会话的第二句');
      expect(pending?.className).toContain('ml-auto');
    });
    expect(assistants()).toHaveLength(1);
    expect(document.body.textContent).toContain('已有会话的第一句');
    hold.release();
    await waitFor(() => expect(assistants()).toHaveLength(2));
    refresh();
    expect(await screen.findByText('已有会话的第一句')).toBeTruthy();
    expect(await screen.findByText('已有会话的第二句')).toBeTruthy();
    expect(await screen.findAllByText(ANSWER)).toHaveLength(2);
    expect(document.querySelector('[data-status="pending"]')).toBeNull();
    expect(composer().value).toBe('');
  });
});
