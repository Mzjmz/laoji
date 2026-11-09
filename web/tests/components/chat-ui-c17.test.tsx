// @vitest-environment jsdom
/** C-17：乐观气泡、空会话、超时与 502/503 只出现一次、停止 abort。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { clearHiddenMemory, createConversation, updateConversation } from '@/lib/chat/api';
<<<<<<< HEAD
import { QA_TIMEOUT_HINT } from '@/lib/errors';
=======
>>>>>>> aa7607aa (fix(PR-3 r2): AI_TIMEOUT qa copy from error-codes.json (qa.timeout), drop hardcoded hint and fake common.error key)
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
<<<<<<< HEAD
    expect((await screen.findByRole('alert')).textContent).toBe(QA_TIMEOUT_HINT);
    once(QA_TIMEOUT_HINT);
=======
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(COPY['qa.timeout']);
    expect(alert.getAttribute('data-copy-key')).toBe('qa.timeout');
    once(COPY['qa.timeout']);
>>>>>>> aa7607aa (fix(PR-3 r2): AI_TIMEOUT qa copy from error-codes.json (qa.timeout), drop hardcoded hint and fake common.error key)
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

  it('停止会 abort 进行中的请求', async () => {
    let signal: AbortSignal | undefined;
    server.use(http.post(MSG, async ({ request }) => {
      signal = request.signal;
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return new HttpResponse(null, { status: 499 });
    }));
    renderChat();
    await screen.findByText('想聊点什么？');
    send('停一下');
    fireEvent.click(await screen.findByRole('button', { name: '停止' }));
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });
});
