// @vitest-environment jsdom
/** C-17：乐观气泡、空会话、超时与 502/503 只出现一次、停止 abort。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { USER_STOP_REASON } from '@/lib/api/client';
import {
  clearHiddenMemory,
  createConversation,
  hideConversation,
  unhideConversation,
  updateConversation,
} from '@/lib/chat/api';
import { server } from '@/mocks/node';
import { mockChat } from '@/mocks/fe-b-chat';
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
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(<ChatShell><ChatThread /></ChatShell>);
}
function send(text: string) {
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}
const users = () => [...document.querySelectorAll('[data-role="user"]')];
function once(text: string) {
  expect(document.body.textContent?.split(text).length).toBe(2);
  expect([...document.querySelectorAll('[role="status"]')].some((n) => n.textContent?.includes(text))).toBe(false);
}
async function openKept() {
  const c = await createConversation({ type: 'chat' });
  await updateConversation(c.id!, { title: '留下' });
  renderChat();
  await screen.findByRole('button', { name: '留下' });
}
function fresh() {
  cleanup();
  sessionStorage.removeItem(HIDDEN);
  clearHiddenMemory();
  mockChat.reset();
  nav.reset();
  server.resetHandlers();
}
afterEach(fresh);

describe('C-17', () => {
  it('发送后立刻出现用户气泡', async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.post(MSG, async () => { await gate; return err(504, 'AI_TIMEOUT'); }));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('立刻可见');
    await waitFor(() => expect(users()).toHaveLength(1));
    expect(users()[0]?.textContent).toContain('立刻可见');
    expect(users()[0]?.getAttribute('data-status')).toBe('pending');
    release();
  });

  it('失败可重试且成功后只有一条', async () => {
    let n = 0;
    server.use(http.post(MSG, () => ((n += 1) === 1 ? err(504, 'AI_TIMEOUT') : undefined)));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('重试同一条');
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    await waitFor(() => expect(users().filter((el) => !el.getAttribute('data-pending'))).toHaveLength(1));
    expect(users()).toHaveLength(1);
    expect(users()[0]?.textContent).toContain('重试同一条');
    expect(n).toBeGreaterThanOrEqual(2);
  });

  it('首条失败不留空未命名，删不掉也在刷新后隐藏', async () => {
    server.use(http.post(MSG, () => err(504, 'AI_TIMEOUT')));
    await openKept();
    send('会失败');
    await screen.findByRole('button', { name: '重试' });
    await waitFor(() => expect(mockChat.state.convs.filter((row) => !row.deleted && !row.title)).toHaveLength(0));
    sessionStorage.removeItem(HIDDEN);
    clearHiddenMemory();
    cleanup();
    renderChat();
    await screen.findByRole('button', { name: '留下' });
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    fresh();
    server.use(
      http.post(MSG, () => err(504, 'AI_TIMEOUT')),
      http.delete('*/api/v1/conversations/:conversationId', () => err(500, 'INTERNAL_ERROR')),
    );
    await openKept();
    send('删不掉');
    await screen.findByRole('button', { name: '重试' });
    await waitFor(() => expect(sessionStorage.getItem(HIDDEN)).toBeTruthy());
    expect(mockChat.state.convs.some((row) => !row.deleted && !row.title)).toBe(true);
    clearHiddenMemory();
    cleanup();
    renderChat();
    await screen.findByRole('button', { name: '留下' });
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
  });

  it('504 与非 JSON 502/503 都只显示一处', async () => {
    server.use(http.post(MSG, () => err(504, 'AI_TIMEOUT')));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('超时');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(COPY['qa.timeout']);
    expect(alert.getAttribute('data-copy-key')).toBe('qa.timeout');
    once(COPY['qa.timeout']);
    for (const status of [502, 503]) {
      fresh();
      server.use(http.post(MSG, () => new HttpResponse('down', { status, headers: { 'Content-Type': 'text/plain' } })));
      renderChat();
      await screen.findByText('想聊点什么？');
      send(`网关${status}`);
      expect((await screen.findByRole('alert')).textContent).toBe(COPY['common.error']);
      once(COPY['common.error']);
    }
  });

  /** 挂住 POST 直到被 abort；delta=true 时先出半句，停止后像服务端那样落下 user + interrupted。 */
  function stopHandler(delta: boolean) {
    const seen: { signal?: AbortSignal } = {};
    server.use(
      http.post(MSG, ({ params, request }) => {
        seen.signal = request.signal;
        const convId = String(params.conversationId);
        const persist = () => {
          if (!delta) return;
          const at = new Date().toISOString();
          type Row = (typeof mockChat.state.messages)[number];
          mockChat.state.messages.push(
            { id: crypto.randomUUID(), conversation_id: convId, role: 'user', content: '停一下', status: 'ok', created_at: at } as Row,
            { id: crypto.randomUUID(), conversation_id: convId, role: 'assistant', content: '半句', status: 'interrupted', created_at: at } as Row,
          );
        };
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            if (delta) ctrl.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"半句"}\n\n'));
            request.signal.addEventListener('abort', () => { persist(); ctrl.error(request.signal.reason); }, { once: true });
          },
        });
        return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    return seen;
  }

  it('出过 delta 后停止：reason=userStop，只剩一条用户消息、中断气泡可重试、无 pending、不计次', async () => {
    const seen = stopHandler(true);
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(seen.signal?.aborted).toBe(true));
    expect(seen.signal?.reason).toBe(USER_STOP_REASON);
    await waitFor(() => expect(document.querySelector('[data-role="assistant"][data-status="interrupted"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull());
    expect(users()).toHaveLength(1);
    expect(users()[0]?.textContent).toContain('停一下');
    expect(document.querySelectorAll('[data-copy-key="qa.interrupted"]')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull();
    // 只有中断气泡那一处红字，没有超时 / 网关 / toast 另报。
    expect(screen.getAllByRole('alert').map((n) => n.getAttribute('data-copy-key'))).toEqual(['qa.interrupted']);
    expect(mockChat.state.qaUsed).toBe(0);
  });

  it('未出 delta 就停止：气泡转失败可重试、不出错误红字、不留空未命名', async () => {
    const seen = stopHandler(false);
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(seen.signal?.reason).toBe(USER_STOP_REASON));
    await waitFor(() => expect(users()[0]?.getAttribute('data-status')).toBe('failed'));
    expect(users()).toHaveLength(1);
    expect(users()[0]?.textContent).toContain('停一下');
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull();
    await waitFor(() => expect(mockChat.state.convs.filter((row) => !row.deleted && !row.title)).toHaveLength(0));
    expect(mockChat.state.qaUsed).toBe(0);
  });

  it('会话栏：隐藏集一变就过滤，取消隐藏后回来', async () => {
    await openKept();
    const id = mockChat.state.convs.find((row) => row.title === '留下')?.id ?? '';
    expect(id).not.toBe('');
    act(() => hideConversation(id));
    await waitFor(() => expect(screen.queryByRole('button', { name: '留下' })).toBeNull());
    act(() => unhideConversation(id));
    await screen.findByRole('button', { name: '留下' });
  });
});
