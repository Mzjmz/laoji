// @vitest-environment jsdom
/** UX90-01：对话一发送就拉 GET /quota，顶栏数字立刻少 1，生成中仍是数字。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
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

const LIMIT = 50;

function quotaBody() {
  return {
    date: '2026-10-23',
    reset_at: '2026-10-23T16:00:00.000Z',
    items: [{ key: 'qa_daily', used: 0, reserved: 0, limit: LIMIT, remaining: LIMIT, warn80: false }],
  };
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});

afterEach(() => cleanup());

describe('UX90-01 发起即刷新配额', () => {
  it('发送后顶栏立刻少 1，生成中仍是数字，并再次 GET /quota', async () => {
    let gets = 0;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get('*/api/v1/quota', () => {
        gets += 1;
        return HttpResponse.json(quotaBody());
      }),
      http.post('*/conversations/:conversationId/messages', async () => {
        await gate;
        const sse = [
          'event: delta',
          'data: {"text":"好"}',
          '',
          'event: done',
          'data: {"message_id":"m-hold","quota_remaining":49,"no_kb_hit":true,"warn80":false}',
          '',
        ].join('\n');
        return new HttpResponse(sse, { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    const top = () => screen.getByTestId('chat-topbar').textContent ?? '';
    await waitFor(() => expect(top()).toContain(`问答 今日剩余 ${LIMIT}/${LIMIT}`));
    const before = gets;
    fireEvent.change(screen.getByTestId('composer'), { target: { value: '会预留一次' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(top()).toContain(`问答 今日剩余 ${LIMIT - 1}/${LIMIT}`));
    expect(top()).not.toContain('生成中');
    expect(gets).toBeGreaterThan(before);
    release();
  });
});
