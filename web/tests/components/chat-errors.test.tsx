// @vitest-environment jsdom
/** P12 / P13 失败卡片：上游、断流、熔断。P12 断流的重试与不计次已在 chat-p12，这里不重复。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { createConversation } from '@/lib/chat/api';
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
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const QUOTA_FULL = '问答 今日剩余 50/50';
const QUOTA_ONCE = '问答 今日剩余 49/50';

const assistants = () => [...document.querySelectorAll('article[data-role="assistant"]')];

function quotaTexts() {
  return [...document.querySelectorAll('[data-quota="qa_daily"]')].map((n) => n.textContent);
}

async function expectQuota(text: string) {
  await waitFor(() => {
    const texts = quotaTexts();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((item) => item === text)).toBe(true);
  });
}

beforeEach(() => {
  nav.push.mockClear();
  nav.replace.mockClear();
});
afterEach(() => cleanup());

function renderChat() {
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

async function openReading() {
  const c = await createConversation({ type: 'reading', book_title: '深度工作' });
  nav.pathname = '/reading';
  nav.reset(`c=${c.id}`);
  renderWithProviders(<ReadingScreen />);
  await screen.findByRole('heading', { level: 1, name: '《深度工作》' });
  return c;
}

async function send(text: string) {
  const before = assistants().length;
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(assistants().length).toBe(before + 1));
}

/** 失败卡片文案与 copy 源逐字相同，带重试；失败不计次，成功重试只扣 1 次。 */
async function expectRetry(key: 'ai.failed' | 'qa.interrupted', status: 'failed' | 'interrupted') {
  await waitFor(() => {
    expect(document.querySelector(`[data-copy-key="${key}"]`)?.textContent).toBe(COPY[key]);
  });
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  expect(mockChat.state.qaUsed).toBe(0);
  await expectQuota(QUOTA_FULL);
  const broken = mockChat.state.messages.find((m) => m.status === status);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(mockChat.state.lastSend?.retry_of).toBe(broken?.id));
  await waitFor(() => expect(mockChat.state.qaUsed).toBe(1));
  await expectQuota(QUOTA_ONCE);
  expect(document.querySelector(`[data-copy-key="${key}"]`)?.textContent).toBe(COPY[key]);
}

describe('P12 / P13 对话错误态', () => {
  it('AC-08-4 P12 上游错误显示 ai.failed，重试带 retry_of，失败不计次成功只扣一次', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    await expectQuota(QUOTA_FULL);
    mockChat.arm({ scenario: 'upstream' });
    await send('上游失败这句话');
    await expectRetry('ai.failed', 'failed');
  });

  it('AC-08-4 P13 网络中断显示 qa.interrupted，重试带 retry_of，失败不计次成功只扣一次', async () => {
    await openReading();
    await expectQuota(QUOTA_FULL);
    mockChat.arm({ scenario: 'interrupt' });
    await send('这句笔记会被掐断');
    await expectRetry('qa.interrupted', 'interrupted');
  });

  it('AC-08-4 P13 上游错误显示 ai.failed，重试带 retry_of，失败不计次成功只扣一次', async () => {
    await openReading();
    await expectQuota(QUOTA_FULL);
    mockChat.arm({ scenario: 'upstream' });
    await send('这句笔记上游失败');
    await expectRetry('ai.failed', 'failed');
  });

  it('AC-08-4 P12 熔断显示 ai.circuit_open，重试带 retry_of，失败不计次成功只扣一次', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    server.use(
      http.post(
        '*/api/v1/conversations/:conversationId/messages',
        () => err(503, 'AI_CIRCUIT_OPEN'),
        {
          once: true,
        },
      ),
    );
    fireEvent.change(screen.getByTestId('composer'), { target: { value: '熔断这一句' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="ai.circuit_open"]')?.textContent).toBe(
        COPY['ai.circuit_open'],
      );
    });
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    expect(mockChat.state.qaUsed).toBe(0);
    await expectQuota(QUOTA_FULL);
    const broken = mockChat.state.messages.find((m) => m.role === 'assistant');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(mockChat.state.lastSend?.retry_of).toBe(broken?.id));
    await waitFor(() => expect(mockChat.state.qaUsed).toBe(1));
    await expectQuota(QUOTA_ONCE);
  });

  it('AC-08-4 P13 熔断显示 ai.circuit_open，重试带 retry_of，失败不计次成功只扣一次', async () => {
    await openReading();
    server.use(
      http.post(
        '*/api/v1/conversations/:conversationId/messages',
        () => err(503, 'AI_CIRCUIT_OPEN'),
        {
          once: true,
        },
      ),
    );
    fireEvent.change(screen.getByTestId('composer'), { target: { value: '熔断这句笔记' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="ai.circuit_open"]')?.textContent).toBe(
        COPY['ai.circuit_open'],
      );
    });
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    expect(mockChat.state.qaUsed).toBe(0);
    const broken = mockChat.state.messages.find((m) => m.role === 'assistant');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(mockChat.state.lastSend?.retry_of).toBe(broken?.id));
    await waitFor(() => expect(mockChat.state.qaUsed).toBe(1));
  });

  it('INTERRUPTED、AI_TIMEOUT、AI_UPSTREAM_ERROR 仍被吞掉：无熔断文案、无重试、不计次', async () => {
    const cases: Array<{ code: string; response: () => Response }> = [
      {
        code: 'INTERRUPTED',
        response: () =>
          new HttpResponse(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode('event: delta\ndata: {"text":"半"}\n\n'),
                );
                controller.close();
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          ),
      },
      { code: 'AI_TIMEOUT', response: () => err(504, 'AI_TIMEOUT') },
      { code: 'AI_UPSTREAM_ERROR', response: () => err(502, 'AI_UPSTREAM_ERROR') },
    ];
    for (const item of cases) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      let posts = 0;
      renderChat();
      await screen.findByText('想聊点什么？');
      server.use(
        http.post('*/api/v1/conversations/:conversationId/messages', () => {
          posts += 1;
          return item.response();
        }),
      );
      fireEvent.change(screen.getByTestId('composer'), {
        target: { value: `${item.code} 仍按原样` },
      });
      fireEvent.click(screen.getByRole('button', { name: '发送' }));
      await waitFor(() => {
        expect(posts).toBe(1);
        expect(screen.getByRole('button', { name: '发送' })).toBeTruthy();
      });
      expect(document.querySelector('[data-copy-key="ai.circuit_open"]')).toBeNull();
      expect(document.querySelector('[data-copy-key="ai.failed"]')).toBeNull();
      expect(document.querySelector('[data-copy-key="qa.interrupted"]')).toBeNull();
      expect(document.querySelector('[data-copy-key="prep.failed"]')).toBeNull();
      if (item.code === 'AI_TIMEOUT') {
        const hint = COPY['qa.timeout'];
        expect(document.body.textContent?.split(hint).length).toBe(2);
        expect(document.querySelectorAll('[data-copy-key="qa.timeout"]')).toHaveLength(1);
        expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
        expect(
          [...document.querySelectorAll('[role="status"]')].some((n) => n.textContent?.includes(hint)),
        ).toBe(false);
      } else {
        expect(document.querySelector('[data-copy-key="common.error"]')).toBeNull();
        expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
      }
      expect(mockChat.state.qaUsed).toBe(0);
      expect(mockChat.state.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
      expect(mockChat.state.lastSend).toBeNull();
    }
  });
});
