// @vitest-environment jsdom
/**
 * C-07 回归保护：worker 挂了，或回答一直不回来时，对话页和知识库问答必须离开纯转圈，
 * 显示失败或排队，并给出重试与刷新。只用 MSW，不连 3001，不连 55321–55324。
 * 生产展示在 ChatThread / turn / AskPanel。本单不改那些文件。
 * 做不到的用例保持 it.fails，并在用例旁写 DEFECT C-07。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { mockChat } from '@/mocks/fe-b-chat';
import { err } from '@/mocks/utils';
import { encodeSse, sseHit } from '../fixtures/chat-sse';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

const { routerRefresh } = vi.hoisted(() => ({ routerRefresh: vi.fn() }));

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({
      push: m.nav.push,
      replace: m.nav.replace,
      prefetch: () => undefined,
      refresh: routerRefresh,
    }),
  };
});

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';
import { AskPanel } from '@/app/knowledge/_components/AskPanel';

/**
 * 页面自己的等待上限没有导出。桥接单任务 15 分钟封顶（worker README），
 * 对话场景超时 60 秒，PPT 轮询 180 秒。推进过这三档，页面若有等待上限就应该已经离开纯转圈。
 */
const PAGE_WAIT_CEILING_MS = 15 * 60 * 1000 + 1000;

const STATUS_KEYS = new Set([
  'ai.failed',
  'qa.interrupted',
  'ai.circuit_open',
  'common.error',
  'common.load_failed',
  'prep.failed',
  'organize.timeout',
  'ppt.failed',
]);

const QUESTION = 'worker 挂了再问一次';

type Surface = 'chat' | 'ask';

let releaseHang: (() => void) | null = null;

function hangForever() {
  return new Promise<Response>((resolve) => {
    releaseHang = () => {
      resolve(new HttpResponse(null, { status: 204 }));
    };
  });
}

function sseOk() {
  return new HttpResponse(encodeSse(sseHit), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function readCue() {
  const keys = [...document.querySelectorAll('[data-copy-key]')]
    .map((node) => node.getAttribute('data-copy-key') ?? '')
    .filter((key) => STATUS_KEYS.has(key));
  const text = document.body.textContent ?? '';
  const queued = /排队|还在生成|稍后刷新/.test(text);
  const retry = screen.queryByRole('button', { name: '重试' });
  const refresh =
    screen.queryByRole('button', { name: '刷新' }) ?? screen.queryByRole('link', { name: '刷新' });
  const spinning = document.querySelector('[data-testid="organizing"]') !== null;
  return { keys, queued, retry, refresh, spinning, prompted: keys.length > 0 || queued };
}

function cueDetail() {
  const cue = readCue();
  return `keys=${cue.keys.join('|') || 'none'} queued=${cue.queued} retry=${!!cue.retry} refresh=${!!cue.refresh} spinning=${cue.spinning}`;
}

async function openSurface(surface: Surface) {
  if (surface === 'chat') {
    nav.pathname = '/chat';
    nav.reset();
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    await screen.findByText('想聊点什么？');
    return;
  }
  nav.pathname = '/knowledge';
  nav.reset();
  renderWithProviders(<AskPanel />);
  await screen.findByRole('heading', { name: '问老己' });
}

function sendQuestion() {
  fireEvent.change(screen.getByTestId('composer'), { target: { value: QUESTION } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

/** 等这一轮的 onSettled 把 GET 做完，再拆页面。中途 reset 会让迟到的 GET 变成未接住的 404。 */
async function flushSettled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  nav.push.mockClear();
  nav.replace.mockClear();
  routerRefresh.mockClear();
  releaseHang = null;
});

afterEach(async () => {
  vi.useRealTimers();
  releaseHang?.();
  releaseHang = null;
  await flushSettled();
  cleanup();
});

describe('C-07 worker 挂了或一直排队', () => {
  it.fails(
    '(a) 对话页：请求挂起超过等待上限后不再只转圈，并给出失败或排队和重试或刷新',
    async () => {
      // DEFECT C-07: useTurn 没有等待上限。挂起的 POST 让 busy 一直为真，Bubbles 只留 data-testid=organizing。
      await openSurface('chat');
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      server.use(http.post('*/api/v1/conversations/:conversationId/messages', () => hangForever()));
      sendQuestion();
      await screen.findByTestId('organizing');
      await vi.advanceTimersByTimeAsync(PAGE_WAIT_CEILING_MS);
      const cue = readCue();
      expect(cue.prompted, `DEFECT C-07 对话页仍无失败或排队。${cueDetail()}`).toBe(true);
      expect(
        cue.retry ?? cue.refresh,
        `DEFECT C-07 对话页没有重试或刷新。${cueDetail()}`,
      ).toBeTruthy();
      expect(cue.spinning && !cue.prompted, `DEFECT C-07 对话页仍只转圈。${cueDetail()}`).toBe(
        false,
      );
    },
    20_000,
  );

  it.fails(
    '(a) 知识库问答：请求挂起超过等待上限后不再只转圈，并给出失败或排队和重试或刷新',
    async () => {
      // DEFECT C-07: AskPanel 共用 useTurn / Bubbles，挂起时同样只转圈。
      await openSurface('ask');
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      server.use(http.post('*/api/v1/conversations/:conversationId/messages', () => hangForever()));
      sendQuestion();
      await screen.findByTestId('organizing');
      await vi.advanceTimersByTimeAsync(PAGE_WAIT_CEILING_MS);
      const cue = readCue();
      expect(cue.prompted, `DEFECT C-07 问答仍无失败或排队。${cueDetail()}`).toBe(true);
      expect(
        cue.retry ?? cue.refresh,
        `DEFECT C-07 问答没有重试或刷新。${cueDetail()}`,
      ).toBeTruthy();
      expect(cue.spinning && !cue.prompted, `DEFECT C-07 问答仍只转圈。${cueDetail()}`).toBe(false);
    },
    20_000,
  );

  it.fails(
    '(b) AI_TIMEOUT 504、5xx 和网络断开都有明确提示和重试',
    async () => {
      // DEFECT C-07: turn.tsx 的 BREAK 吞掉 AI_TIMEOUT、AI_UPSTREAM_ERROR、INTERRUPTED。
      // 网络断开在 stream.ts 里记成 INTERRUPTED。TurnFailure 只给熔断画重试按钮。
      const responses: Array<{ label: string; response: () => Response }> = [
        { label: 'AI_TIMEOUT 504', response: () => err(504, 'AI_TIMEOUT') },
        { label: 'AI_UPSTREAM_ERROR 502', response: () => err(502, 'AI_UPSTREAM_ERROR') },
        { label: 'INTERNAL_ERROR 500', response: () => err(500, 'INTERNAL_ERROR') },
        {
          label: 'non-json 503',
          response: () => new HttpResponse('down', { status: 503 }),
        },
        { label: 'network', response: () => HttpResponse.error() },
      ];
      const misses: string[] = [];
      for (const surface of ['chat', 'ask'] as const) {
        for (const item of responses) {
          cleanup();
          server.resetHandlers();
          mockChat.reset();
          nav.push.mockClear();
          nav.replace.mockClear();
          await openSurface(surface);
          server.use(
            http.post('*/api/v1/conversations/:conversationId/messages', () => item.response()),
          );
          sendQuestion();
          await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy());
          const cue = readCue();
          if (!cue.prompted || !cue.retry) {
            misses.push(`${surface} ${item.label}: ${cueDetail()}`);
          }
          await flushSettled();
        }
      }
      expect(misses, `DEFECT C-07\n${misses.join('\n')}`).toEqual([]);
    },
    20_000,
  );

  it.fails('(c) 点重试会把同一句再发出去', async () => {
    // DEFECT C-07: 失败态没有「重试」，点不到，也就不会第二次 POST。
    const misses: string[] = [];
    for (const surface of ['chat', 'ask'] as const) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      const bodies: Array<{ content?: string }> = [];
      let posts = 0;
      await openSurface(surface);
      server.use(
        http.post('*/api/v1/conversations/:conversationId/messages', async ({ request }) => {
          posts += 1;
          bodies.push((await request.json()) as { content?: string });
          return posts === 1 ? err(504, 'AI_TIMEOUT') : sseOk();
        }),
      );
      sendQuestion();
      await waitFor(() => expect(posts).toBe(1));
      const retry = screen.queryByRole('button', { name: '重试' });
      if (!retry) {
        misses.push(`${surface}: 没有重试按钮，posts=${posts}`);
        continue;
      }
      fireEvent.click(retry);
      try {
        await waitFor(() => expect(posts).toBe(2));
      } catch {
        misses.push(`${surface}: 点击后 posts=${posts}`);
        continue;
      }
      if (bodies[1]?.content !== QUESTION) {
        misses.push(`${surface}: 第二次正文是 ${bodies[1]?.content ?? '空'}`);
      }
      await flushSettled();
    }
    expect(misses, `DEFECT C-07\n${misses.join('\n')}`).toEqual([]);
  });

  it.fails('(d) 刷新入口存在且可点，点击后重新取会话或刷新路由', async () => {
    // DEFECT C-07: 页面没有「刷新」。晚到的回答无法靠刷新补上。
    const misses: string[] = [];
    for (const surface of ['chat', 'ask'] as const) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      routerRefresh.mockClear();
      const calls: string[] = [];
      const current = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`);
        return current(input, init);
      }) as typeof fetch;
      try {
        await openSurface(surface);
        server.use(
          http.post('*/api/v1/conversations/:conversationId/messages', () =>
            err(504, 'AI_TIMEOUT'),
          ),
        );
        sendQuestion();
        await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy());
        const refresh =
          screen.queryByRole('button', { name: '刷新' }) ??
          screen.queryByRole('link', { name: '刷新' });
        if (!refresh) {
          misses.push(`${surface}: 没有刷新入口`);
          continue;
        }
        if (refresh.hasAttribute('disabled') || refresh.getAttribute('aria-disabled') === 'true') {
          misses.push(`${surface}: 刷新不可点`);
          continue;
        }
        const before = calls.length;
        const refreshCalls = routerRefresh.mock.calls.length;
        fireEvent.click(refresh);
        try {
          await waitFor(() => {
            const got = calls
              .slice(before)
              .some((line) => /GET /.test(line) && line.includes('/conversations/'));
            expect(got || routerRefresh.mock.calls.length > refreshCalls).toBe(true);
          });
        } catch {
          misses.push(`${surface}: 点击刷新后没有重新取会话，也没有 router.refresh`);
        }
        await flushSettled();
      } finally {
        globalThis.fetch = current;
      }
    }
    expect(misses, `DEFECT C-07\n${misses.join('\n')}`).toEqual([]);
  });
});
