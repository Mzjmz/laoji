// @vitest-environment jsdom
/** C-17：乐观气泡、空会话、超时与 502/503 只出现一次、停止 abort。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { USER_STOP_REASON } from '@/lib/api/client';
import { clearHiddenMemory, createConversation, updateConversation } from '@/lib/chat/api';
import { clearUserStoppedIds } from '@/app/chat/_components/turn';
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
  clearUserStoppedIds();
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
  it('新会话首句 JSON 500 不留空未命名，刷新后仍没有', async () => {
    server.use(http.post(MSG, () => err(500, 'INTERNAL_ERROR')));
    await openKept();
    send('普通五百');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(COPY['common.error']);
    await waitFor(() => {
      expect(mockChat.state.convs.filter((row) => !row.deleted && !row.title)).toHaveLength(0);
      expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    });
    expect(document.querySelectorAll('[data-copy-key="common.error"]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '留下' })).toBeTruthy();
    sessionStorage.removeItem(HIDDEN);
    clearHiddenMemory();
    cleanup();
    renderChat();
    await screen.findByRole('button', { name: '留下' });
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    expect(mockChat.state.convs.filter((row) => !row.deleted && !row.title)).toHaveLength(0);
  });
  it('已有消息的会话遇 JSON 500 仍保留', async () => {
    const c = await createConversation({ type: 'chat' });
    await updateConversation(c.id!, { title: '已有' });
    mockChat.state.messages.push({
      id: crypto.randomUUID(),
      conversation_id: c.id!,
      role: 'user',
      content: '原先那句',
      status: 'ok',
      created_at: new Date().toISOString(),
    } as (typeof mockChat.state.messages)[number]);
    server.use(http.post(MSG, () => err(500, 'INTERNAL_ERROR')));
    nav.reset(`c=${c.id}`);
    renderChat();
    await screen.findByRole('button', { name: '已有' });
    send('再失败一次');
    expect((await screen.findByRole('alert')).getAttribute('data-copy-key')).toBe('common.error');
    await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy());
    expect(mockChat.state.convs.find((row) => row.id === c.id)?.deleted).toBeFalsy();
    expect(screen.getByRole('button', { name: '已有' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
    expect(document.querySelectorAll('[data-copy-key="common.error"]')).toHaveLength(1);
  });
  it('首句已落库后再遇 JSON 500 不删该会话', async () => {
    server.use(http.post(MSG, ({ params }) => {
      const convId = String(params.conversationId);
      const conv = mockChat.state.convs.find((row) => row.id === convId);
      if (conv && !conv.title) conv.title = '关于已落下';
      mockChat.state.messages.push({
        id: crypto.randomUUID(),
        conversation_id: convId,
        role: 'user',
        content: '已经落下',
        status: 'ok',
        created_at: new Date().toISOString(),
      } as (typeof mockChat.state.messages)[number]);
      return err(500, 'INTERNAL_ERROR');
    }));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('已经落下');
    await screen.findByRole('alert');
    await screen.findByRole('button', { name: '关于已落下' });
    await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy());
    const kept = mockChat.state.convs.find((row) => row.title === '关于已落下');
    expect(kept?.deleted).toBeFalsy();
    expect(mockChat.state.messages.some((m) => m.conversation_id === kept?.id)).toBe(true);
    expect(screen.getByRole('button', { name: '关于已落下' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
  });
  it('首轮遇 AI_CIRCUIT_OPEN 不删会话', async () => {
    server.use(http.post(MSG, () => err(503, 'AI_CIRCUIT_OPEN'), { once: true }));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('熔断这一句');
    await waitFor(() => {
      expect(document.querySelector('[data-cell="S35"] [data-copy-key="ai.circuit_open"]')?.textContent).toBe(
        COPY['ai.circuit_open'],
      );
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy());
    const kept = mockChat.state.convs.find((row) => !row.deleted);
    expect(kept?.id).toBeTruthy();
    expect(kept?.deleted).toBeFalsy();
    expect(sessionStorage.getItem(HIDDEN) ?? '').not.toContain(kept!.id!);
    expect(screen.getByRole('button', { name: '未命名' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    sessionStorage.removeItem(HIDDEN);
    clearHiddenMemory();
    cleanup();
    renderChat();
    await screen.findByRole('button', { name: '未命名' });
    expect(mockChat.state.convs.find((row) => row.id === kept?.id)?.deleted).toBeFalsy();
    expect(screen.queryByRole('button', { name: '未命名' })).toBeTruthy();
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
  function holdStop(delta: boolean) {
    const seen: { signal?: AbortSignal } = {};
    server.use(http.post(MSG, ({ params, request }) => {
      seen.signal = request.signal;
      const convId = String(params.conversationId);
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          if (delta) ctrl.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"半句"}\n\n'));
          request.signal.addEventListener('abort', () => {
            if (delta) {
              const at = new Date().toISOString();
              const row = mockChat.state.messages;
              row.push(
                { id: crypto.randomUUID(), conversation_id: convId, role: 'user', content: '停一下', status: 'ok', created_at: at } as (typeof row)[number],
                { id: crypto.randomUUID(), conversation_id: convId, role: 'assistant', content: '半句', status: 'interrupted', created_at: at } as (typeof row)[number],
              );
            }
            ctrl.error(request.signal.reason);
          }, { once: true });
        },
      });
      return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }));
    return seen;
  }

  it('出过 delta 后停止：reason=userStop，中断气泡可重试，不计次', async () => {
    const seen = holdStop(true);
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(seen.signal?.reason).toBe(USER_STOP_REASON));
    await waitFor(() => expect(document.querySelector('[data-role="assistant"][data-status="interrupted"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull());
    expect(users()).toHaveLength(1);
    expect(document.querySelectorAll('[data-copy-key="common.stopped"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="common.stopped"]')?.textContent).toBe(COPY['common.stopped']);
    expect(document.querySelectorAll('[data-copy-key="qa.interrupted"]')).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(mockChat.state.qaUsed).toBe(0);
  });

  it('未出 delta 就停止：气泡转失败可重试，不留空未命名', async () => {
    const seen = holdStop(false);
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(seen.signal?.reason).toBe(USER_STOP_REASON));
    await waitFor(() => expect(users()[0]?.getAttribute('data-status')).toBe('failed'));
    expect(users()).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(mockChat.state.convs.filter((row) => !row.deleted && !row.title)).toHaveLength(0));
  });

  it('连点两次只建一个会话', async () => {
    let creates = 0;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.post('*/api/v1/conversations', async () => {
      creates += 1;
      await gate;
      return HttpResponse.json({ id: '10000000-0000-4000-8000-000000000099', type: 'chat', use_kb: false });
    }));
    try {
      renderChat();
      await screen.findByText('想聊点什么？');
      fireEvent.change(screen.getByTestId('composer'), { target: { value: '连点' } });
      const button = screen.getByRole('button', { name: '发送' });
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() => expect(creates).toBe(1));
      const sendBtn = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement;
      expect(sendBtn.disabled).toBe(true);
      expect(creates).toBe(1);
    } finally {
      release();
    }
  });
});
