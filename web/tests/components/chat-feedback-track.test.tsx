// @vitest-environment jsdom
/**
 * Q35-02：聊天点赞 / 点踩在 PUT 成功后上报 qa_feedback。
 * 再点同一按钮取消（feedback=null）不上报。PUT 500 不上报。
 * props 只有 value、answer_id、job_card_id。聊天没有岗位卡，job_card_id 恒为 null。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { server } from '@/mocks/node';
import { _eventPosts } from '@/mocks/handlers';
import { err, MOCK_BASE } from '@/mocks/utils';
import { _queue, _resetTrack, flush } from '@/lib/track';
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

import { ChatThread } from '@/app/chat/_components/ChatThread';

type Tracked = { name?: string; props?: Record<string, unknown> };

function qaEvents(): Tracked[] {
  return _eventPosts().flatMap((post) => {
    const body = post.body as { events?: Tracked[] } | null;
    return (body?.events ?? []).filter((event) => event.name === 'qa_feedback');
  });
}

function answerId(): string {
  const article = document.querySelector('article[data-role="assistant"]');
  const id = article?.getAttribute('data-id');
  if (!id) throw new Error('missing assistant id');
  return id;
}

function thumb(name: '有帮助' | '没有帮助') {
  return screen.getByRole('button', { name });
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  _resetTrack();
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

function renderThread() {
  return renderWithProviders(<ChatThread />);
}

async function openAnswer() {
  renderThread();
  await screen.findByText('想聊点什么？');
  fireEvent.change(screen.getByTestId('composer'), { target: { value: '讲一下检查点' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  // 生成中会先出现禁用的赞。等回答落地、按钮可点后再取 id。
  await waitFor(() => {
    expect(document.querySelector('article[data-role="assistant"]')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '有帮助' })).toHaveLength(1);
    expect(thumb('有帮助').hasAttribute('disabled')).toBe(false);
  });
  return answerId();
}

async function postedQa(): Promise<Tracked[]> {
  await flush();
  return qaEvents();
}

function expectFeedback(event: Tracked | undefined, value: 'up' | 'down', id: string) {
  expect(event?.name).toBe('qa_feedback');
  expect(event?.props).toEqual({ value, answer_id: id, job_card_id: null });
  expect(Object.keys(event?.props ?? {})).toEqual(['value', 'answer_id', 'job_card_id']);
}

describe('qa_feedback', () => {
  it('点赞成功上报 value=up，props 恰好三个键且 job_card_id 为 null', async () => {
    const id = await openAnswer();
    fireEvent.click(thumb('有帮助'));
    await waitFor(() => expect(thumb('有帮助').getAttribute('aria-pressed')).toBe('true'));
    const events = await postedQa();
    expect(events).toHaveLength(1);
    expectFeedback(events[0], 'up', id);
    expect(_queue()).toEqual([]);
  });

  it('点踩成功上报 value=down，props 恰好三个键且 job_card_id 为 null', async () => {
    const id = await openAnswer();
    fireEvent.click(thumb('没有帮助'));
    await waitFor(() => expect(thumb('没有帮助').getAttribute('aria-pressed')).toBe('true'));
    const events = await postedQa();
    expect(events).toHaveLength(1);
    expectFeedback(events[0], 'down', id);
    expect(_queue()).toEqual([]);
  });

  it('再点同一按钮取消不上报', async () => {
    const id = await openAnswer();
    fireEvent.click(thumb('有帮助'));
    await waitFor(() => expect(thumb('有帮助').getAttribute('aria-pressed')).toBe('true'));
    expect(await postedQa()).toHaveLength(1);

    fireEvent.click(thumb('有帮助'));
    await waitFor(() => expect(thumb('有帮助').getAttribute('aria-pressed')).toBe('false'));
    const events = await postedQa();
    expect(events).toHaveLength(1);
    expectFeedback(events[0], 'up', id);
    expect(_queue()).toEqual([]);

    fireEvent.click(thumb('没有帮助'));
    await waitFor(() => expect(thumb('没有帮助').getAttribute('aria-pressed')).toBe('true'));
    expect(await postedQa()).toHaveLength(2);

    fireEvent.click(thumb('没有帮助'));
    await waitFor(() => expect(thumb('没有帮助').getAttribute('aria-pressed')).toBe('false'));
    const afterCancel = await postedQa();
    expect(afterCancel).toHaveLength(2);
    expectFeedback(afterCancel[0], 'up', id);
    expectFeedback(afterCancel[1], 'down', id);
    expect(_queue()).toEqual([]);
  });

  it('PUT 500 不上报', async () => {
    await openAnswer();
    let pending = 0;
    const gate: { release: (() => void) | null } = { release: null };
    server.use(
      http.put(`${MOCK_BASE}/messages/:messageId/feedback`, async () => {
        pending += 1;
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        return err(500, 'INTERNAL_ERROR');
      }),
    );
    fireEvent.click(thumb('有帮助'));
    await waitFor(() => expect(pending).toBe(1));
    gate.release?.();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(_queue().some((event) => event.name === 'qa_feedback')).toBe(false);
    expect(await postedQa()).toEqual([]);
    expect(thumb('有帮助').getAttribute('aria-pressed')).toBe('false');
    expect(thumb('没有帮助').getAttribute('aria-pressed')).toBe('false');
  });
});
