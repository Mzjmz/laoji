// @vitest-environment jsdom
/**
 * FE-err-dup：额度用尽和带 JSON 的 INTERNAL_ERROR 只留气泡红字。
 * 列表首帧就用 sessionStorage 里的隐藏集，已有标题或被藏起的空标题不闪「未命名」。
 */
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { hideConversation, type Conversation } from '@/lib/chat/api';
import { registerErrorSink } from '@/lib/errors';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { chatHandlers, mockChat } from '@/mocks/fe-b-chat';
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

import { ConvList } from '@/app/chat/_components/ConvList';
import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

const HIDDEN_KEY = 'fx-chat-hidden-conv';
const TITLED = '10000000-0000-4000-8000-0000000000a1';
const HIDDEN = '10000000-0000-4000-8000-0000000000a2';
const CACHED = '10000000-0000-4000-8000-0000000000a3';
const NOW = '2026-11-10T01:00:00.000Z';

function useChatQuota() {
  server.use(
    ...chatHandlers.filter(
      (h) => h.info.method === 'GET' && String(h.info.path).endsWith('/quota'),
    ),
  );
}

function BindSink() {
  const toast = useToast();
  useEffect(() => {
    registerErrorSink({ toast, toLogin: () => undefined });
  }, [toast]);
  return null;
}

function renderChat() {
  nav.pathname = '/chat';
  return renderWithProviders(
    <>
      <BindSink />
      <ChatShell>
        <ChatThread />
      </ChatShell>
    </>,
  );
}

function makeClient() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retry: false, staleTime: Infinity },
  });
  return client;
}

function row(id: string, title: string | null): Conversation {
  return { id, type: 'chat', title, updated_at: NOW } as Conversation;
}

function renderList(client: ReturnType<typeof makeClient>) {
  nav.pathname = '/chat';
  return render(
    <QueryClientProvider client={client}>
      <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />
    </QueryClientProvider>,
  );
}

function watchUntitled() {
  const flashes: string[] = [];
  const obs = new MutationObserver(() => {
    if (screen.queryByRole('button', { name: '未命名' })) flashes.push('未命名');
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  return {
    flashes,
    stop() {
      obs.disconnect();
    },
  };
}

async function send(text: string) {
  renderChat();
  await screen.findByText('想聊点什么？');
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  sessionStorage.removeItem(HIDDEN_KEY);
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
});

afterEach(() => {
  sessionStorage.removeItem(HIDDEN_KEY);
  registerErrorSink({ toast: () => undefined, toLogin: () => undefined });
  cleanup();
});

describe('发送失败只留气泡红字', () => {
  beforeEach(() => {
    useChatQuota();
  });

  it('额度用尽后再发只出现一处 quota.exhausted，没有相同 toast', async () => {
    server.use(
      http.post('*/api/v1/conversations/:conversationId/messages', () => {
        mockChat.state.qaUsed = 50;
        return err(429, 'QUOTA_EXCEEDED', { key: 'qa_daily', limit: 50, remaining: 0 });
      }),
    );
    await send('额度用尽后再发');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('quota.exhausted');
    expect(alert.textContent).toBe(t('quota.exhausted', { 功能: '问答' }));
    expect(document.querySelectorAll('[data-copy-key="quota.exhausted"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"][data-copy-key="quota.exhausted"]')).toBeNull();
    await waitFor(() => {
      expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(true);
    });
  });

  it('JSON INTERNAL_ERROR 只出现一处 common.error，没有相同 toast', async () => {
    server.use(
      http.post('*/api/v1/conversations/:conversationId/messages', () =>
        err(500, 'INTERNAL_ERROR'),
      ),
    );
    await send('服务返回 JSON 错误');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(COPY['common.error']);
    expect(document.querySelectorAll('[data-copy-key="common.error"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"][data-copy-key="common.error"]')).toBeNull();
  });

  it.each([
    ['缺 message', '{"code":"INTERNAL_ERROR"}'],
    ['JSON 被截断', '{"code":"INTERNAL_ERROR"'],
  ])('SSE 中途 %s 的 INTERNAL_ERROR 只出一处红字', async (_label, data) => {
    server.use(
      http.post(
        '*/api/v1/conversations/:conversationId/messages',
        () =>
          new HttpResponse(`event: delta\ndata: {"text":"半"}\n\nevent: error\ndata: ${data}\n\n`, {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    await send('字段不全');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(document.querySelectorAll('[data-copy-key="common.error"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"][data-copy-key="common.error"]')).toBeNull();
  });

  it('非 JSON 的 500 仍 toast，气泡红字也在', async () => {
    server.use(
      http.post(
        '*/api/v1/conversations/:conversationId/messages',
        () => new HttpResponse('down', { status: 500, statusText: 'Internal Server Error' }),
      ),
    );
    await send('网关没有 JSON');
    await waitFor(() => {
      expect(document.querySelector('[role="alert"][data-copy-key="common.error"]')).toBeTruthy();
      expect(document.querySelector('[role="status"][data-copy-key="common.error"]')).toBeTruthy();
    });
  });
});

describe('会话列表刷新不闪未命名', () => {
  it('缓存已在时，已有标题和详情标题立刻出现，隐藏的空标题不闪未命名', async () => {
    hideConversation(HIDDEN);
    const client = makeClient();
    client.setQueryData(['conversations', 'chat', ''], {
      items: [row(TITLED, '已有标题'), row(HIDDEN, null), row(CACHED, null)],
      next_cursor: null,
    });
    client.setQueryData(['conversation', CACHED], row(CACHED, '详情标题'));
    const watch = watchUntitled();
    renderList(client);
    expect(screen.getByRole('button', { name: '已有标题' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '详情标题' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    watch.stop();
    expect(watch.flashes).toEqual([]);
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
  });

  it('冷刷新后列表回来，隐藏的空标题仍然不出现未命名', async () => {
    hideConversation(HIDDEN);
    server.use(
      http.get('*/api/v1/conversations', () =>
        HttpResponse.json({
          items: [row(TITLED, '已有标题'), row(HIDDEN, null)],
          next_cursor: null,
        }),
      ),
    );
    const watch = watchUntitled();
    renderList(makeClient());
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    expect(await screen.findByRole('button', { name: '已有标题' })).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    watch.stop();
    expect(watch.flashes).toEqual([]);
  });

  it('有标题的隐藏会话取消隐藏并出现', async () => {
    hideConversation(TITLED);
    const client = makeClient();
    client.setQueryData(['conversations', 'chat', ''], {
      items: [row(TITLED, '已有标题')],
      next_cursor: null,
    });
    renderList(client);
    expect(screen.getByRole('button', { name: '已有标题' })).toBeTruthy();
    await waitFor(() => expect(sessionStorage.getItem(HIDDEN_KEY)).not.toContain(TITLED));
  });

  it('不在隐藏集里的空标题仍然显示未命名', () => {
    const client = makeClient();
    client.setQueryData(['conversations', 'chat', ''], {
      items: [row('10000000-0000-4000-8000-0000000000a4', null)],
      next_cursor: null,
    });
    renderList(client);
    expect(screen.getByRole('button', { name: '未命名' })).toBeTruthy();
  });
});
