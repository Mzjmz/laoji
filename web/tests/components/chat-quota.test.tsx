// @vitest-environment jsdom
/**
 * P12 / P13 页内 qa_daily（上限 50）。额度页归 Q5-09，这里不测。
 * 提醒规则：成功结算使 used >= max(1, floor(limit * 0.8)) 时当天提示一次。
 * 与用尽同一次也提示。文案走附录 F：quota.warn80 / quota.exhausted，{功能} 用问答。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { chatHandlers, mockChat } from '@/mocks/fe-b-chat';
import { server } from '@/mocks/node';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

/** prep 的 /quota 在前面且默认放行；本文件改用 FE-B 有状态 qa_daily（上限 50）。 */
const useChatQuota = () =>
  server.use(
    ...chatHandlers.filter(
      (h) => h.info.method === 'GET' && String(h.info.path).endsWith('/quota'),
    ),
  );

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

const QA_LIMIT = 50;
/** 上限 50 时 floor(50*0.8)=40，再与最小阈值 1 取较大值。 */
const WARN_AT = Math.max(1, Math.floor(QA_LIMIT * 0.8));
const FEATURE = '问答';
const WARN_LEFT = QA_LIMIT - WARN_AT;

const assistants = () => [...document.querySelectorAll('article[data-role="assistant"]')];

function renderChat() {
  nav.pathname = '/chat';
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

async function renderReading() {
  nav.pathname = '/reading';
  const c = await createConversation({ type: 'reading', book_title: '额度书' });
  nav.reset(`c=${c.id}`);
  renderWithProviders(<ReadingScreen />);
  return c;
}

async function send(text: string) {
  const before = assistants().length;
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(assistants().length).toBe(before + 1));
}

function quotaTexts() {
  return screen.getAllByText(/问答 今日剩余/).map((el) => el.textContent ?? '');
}

async function expectQuota(remaining: number) {
  const needle = `今日剩余 ${remaining}/${QA_LIMIT}`;
  await waitFor(() => {
    const texts = quotaTexts();
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).toContain(needle);
  });
}

/** 统计之后发出的 POST .../messages。调用方负责 stop。 */
function watchMessagePosts() {
  const orig = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method === 'POST' && url.includes('/messages')) posts += 1;
    return orig(input, init);
  }) as typeof fetch;
  return {
    get posts() {
      return posts;
    },
    stop() {
      globalThis.fetch = orig;
    },
  };
}

async function refuseAnotherSend() {
  const watch = watchMessagePosts();
  try {
    const composer = screen.getByTestId('composer');
    fireEvent.change(composer, { target: { value: '第 51 次不该发出' } });
    const form = composer.closest('form');
    expect(form).toBeTruthy();
    fireEvent.submit(form!);
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await Promise.resolve();
    expect(watch.posts).toBe(0);
  } finally {
    watch.stop();
  }
}

const pages = [
  { page: 'P12', open: async () => renderChat() },
  { page: 'P13', open: async () => renderReading() },
] as const;

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  useChatQuota();
  expect(WARN_AT).toBe(40);
  expect(QUOTA_LABEL.qa_daily).toBe(FEATURE);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('P12 / P13 qa_daily 页内额度', () => {
  it.each(pages)('$page 第 40 次成功只提示一次 quota.warn80，功能名插成问答', async ({ open }) => {
    mockChat.state.qaUsed = WARN_AT - 1;
    await open();
    await expectQuota(QA_LIMIT - (WARN_AT - 1));
    await send('第四十次');
    const toast = await screen.findByText(t('quota.warn80', { 功能: FEATURE, n: WARN_LEFT }));
    expect(toast.getAttribute('data-copy-key')).toBe('quota.warn80');
    expect(toast.textContent).toBe('今天的问答还剩 10 次，明天 0 点恢复');
    expect(document.querySelectorAll('[data-copy-key="quota.warn80"]')).toHaveLength(1);
    await expectQuota(WARN_LEFT);
    await send('第四十一次');
    await expectQuota(WARN_LEFT - 1);
    expect(document.querySelectorAll('[data-copy-key="quota.warn80"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('还剩 9 次');
  });

  it('P12 第 40 次提示后，P13 再成功一次不再提示，剩余次数沿用同一 qa_daily', async () => {
    mockChat.state.qaUsed = WARN_AT - 1;
    renderChat();
    await expectQuota(QA_LIMIT - (WARN_AT - 1));
    await send('第四十次');
    expect(await screen.findByText(/今天的问答还剩 10 次/)).toBeTruthy();
    cleanup();
    await renderReading();
    await expectQuota(WARN_LEFT);
    expect(document.querySelector('[data-copy-key="quota.warn80"]')).toBeNull();
    await send('第四十一次在读书页');
    await expectQuota(WARN_LEFT - 1);
    expect(document.querySelector('[data-copy-key="quota.warn80"]')).toBeNull();
    expect(document.body.textContent).not.toContain('还剩 9 次');
  });

  it.each(pages)(
    '$page 第 50 次成功后输入禁用并显示 quota.exhausted，再次提交不发请求',
    async ({ open }) => {
      mockChat.state.qaUsed = QA_LIMIT - 1;
      await open();
      await expectQuota(1);
      await send('第五十次');
      await expectQuota(0);
      expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(true);
      expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
      const exhausted = document.querySelector('[data-copy-key="quota.exhausted"]');
      expect(exhausted?.textContent).toBe(t('quota.exhausted', { 功能: FEATURE }));
      expect(exhausted?.textContent).toBe('今天的问答次数用完了，明天 0 点（北京时间）恢复');
      const toast = await screen.findByText(t('quota.warn80', { 功能: FEATURE, n: 0 }));
      expect(toast.getAttribute('data-copy-key')).toBe('quota.warn80');
      expect(toast.textContent).toBe('今天的问答还剩 0 次，明天 0 点恢复');
      expect(document.querySelectorAll('[data-copy-key="quota.warn80"]')).toHaveLength(1);
      await refuseAnotherSend();
    },
  );

  it('P12 用掉的次数在 P13 可见，P13 再用后回到 P12 也减少', async () => {
    renderChat();
    await expectQuota(QA_LIMIT);
    await send('对话里用掉一次');
    await expectQuota(QA_LIMIT - 1);
    cleanup();
    await renderReading();
    await expectQuota(QA_LIMIT - 1);
    await send('读书里再用掉一次');
    await expectQuota(QA_LIMIT - 2);
    cleanup();
    nav.reset();
    renderChat();
    await expectQuota(QA_LIMIT - 2);
  });

  for (const page of ['P12', 'P13'] as const) {
    it(`${page} 用尽后时钟跨过北京时间 0 点，输入与额度恢复`, async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-23T07:00:00.000Z'));
      mockChat.state.qaUsed = QA_LIMIT;
      if (page === 'P12') renderChat();
      else await renderReading();
      expect(
        await screen.findByText('今天的问答次数用完了，明天 0 点（北京时间）恢复'),
      ).toBeTruthy();
      expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(true);
      cleanup();
      vi.setSystemTime(new Date('2026-10-23T16:30:00.000Z'));
      if (page === 'P12') renderChat();
      else await renderReading();
      const badges = await screen.findAllByText(/问答 今日剩余/);
      for (const badge of badges) expect(badge.textContent).toContain('今日剩余 50/50');
      expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(false);
      expect(document.querySelector('[data-copy-key="quota.exhausted"]')).toBeNull();
    });
  }

  it('上海日界（UTC 15:59:59 / 16:00:00）后聚焦再拉一次额度，页面显示服务端剩余', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-23T15:59:59.000Z'));
    const boundary = Date.parse('2026-10-23T16:00:00.000Z');
    let gets = 0;
    server.use(
      http.get('*/api/v1/quota', () => {
        gets += 1;
        const after = Date.now() >= boundary;
        const remaining = after ? QA_LIMIT : 0;
        return HttpResponse.json({
          date: after ? '2026-10-24' : '2026-10-23',
          reset_at: '2026-10-23T16:00:00.000Z',
          items: [
            {
              key: 'qa_daily',
              used: QA_LIMIT - remaining,
              reserved: 0,
              limit: QA_LIMIT,
              remaining,
              warn80: false,
            },
          ],
        });
      }),
    );
    renderChat();
    await expectQuota(0);
    const mounted = gets;
    expect(mounted).toBeGreaterThan(0);

    vi.setSystemTime(new Date(boundary));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(gets).toBe(mounted);
    for (const text of quotaTexts()) expect(text).toContain(`今日剩余 0/${QA_LIMIT}`);

    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    await expectQuota(QA_LIMIT);
    expect(gets).toBe(mounted + 1);
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(false);
    expect(document.querySelector('[data-copy-key="quota.exhausted"]')).toBeNull();
  });
});
