// @vitest-environment jsdom
/**
 * T86-02r：刷新时押题仍在生成。questions_status=generating 且其余字段不在飞行中，
 * useJobCard 的 refetchInterval 保持开启，直到状态离开 generating（题目随之出现）。
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { isJobCardInFlight, makeQueryClient, qk, useJobCard, type JobCard } from '@/lib/api/hooks';
import { server } from '@/mocks/node';

const ID = '00000000-0000-4000-8000-0000000000c1';
const POLL_MS = 40;

function settled(over: Partial<JobCard> = {}): JobCard {
  return {
    id: ID,
    phase: 'done',
    analyze_status: 'ready',
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    questions_status: 'none',
    questions: [],
    j14_free_pending: false,
    ...over,
  };
}

function refetchIntervalOf(qc: QueryClient, id: string): number | false {
  const query = qc.getQueryCache().find({ queryKey: qk.jobCard(id) });
  const observer = query?.observers[0];
  if (!query || !observer) throw new Error('job card observer missing');
  const interval = observer.options.refetchInterval;
  if (typeof interval === 'function') {
    const value = interval(query);
    return value === undefined || value === false ? false : value;
  }
  return interval === undefined || interval === false ? false : interval;
}

describe('押题生成中刷新后继续轮询', () => {
  it('questions_status=generating 算飞行中；离开后停止；原有飞行条件不变', () => {
    expect(isJobCardInFlight(settled({ questions_status: 'generating', questions: [] }))).toBe(
      true,
    );
    // 题目先到、状态仍是 generating 时不能停。停的条件是状态离开 generating。
    expect(
      isJobCardInFlight(
        settled({
          questions_status: 'generating',
          questions: [{ id: 'q1', stem: '讲一个项目' }],
        }),
      ),
    ).toBe(true);
    expect(
      isJobCardInFlight(
        settled({ questions_status: 'ready', questions: [{ id: 'q1', stem: '讲一个项目' }] }),
      ),
    ).toBe(false);
    expect(isJobCardInFlight(settled({ questions_status: 'failed', questions: [] }))).toBe(false);
    expect(isJobCardInFlight(settled({ questions_status: 'none' }))).toBe(false);
    expect(isJobCardInFlight(undefined)).toBe(false);
    expect(isJobCardInFlight(settled({ phase: 'running', questions_status: 'none' }))).toBe(true);
    expect(
      isJobCardInFlight(settled({ analyze_status: 'generating', questions_status: 'none' })),
    ).toBe(true);
    expect(
      isJobCardInFlight(
        settled({
          questions_status: 'none',
          step_status: { breakdown: 'ok', match: 'running', plan: 'pending' },
        }),
      ),
    ).toBe(true);
  });

  it('刷新后空缓存拉到 generating 会保持 refetchInterval，出题后关闭', async () => {
    let hits = 0;
    let status: 'generating' | 'ready' = 'generating';
    server.use(
      http.get('*/api/v1/job-cards/:jobCardId', () => {
        hits += 1;
        const done = status === 'ready';
        return HttpResponse.json(
          settled({
            questions_status: status,
            questions: done ? [{ id: 'q1', stem: '讲一个项目' }] : [],
          }),
        );
      }),
    );
    const qc = makeQueryClient();
    const { result, unmount } = renderHook(() => useJobCard(ID, { pollMs: POLL_MS }), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current.data?.questions_status).toBe('generating');
      expect(hits).toBeGreaterThanOrEqual(2);
    });
    expect(result.current.data?.phase).toBe('done');
    expect(result.current.data?.analyze_status).toBe('ready');
    expect(result.current.data?.step_status).toEqual({
      breakdown: 'ok',
      match: 'ok',
      plan: 'ok',
    });
    expect(isJobCardInFlight(result.current.data)).toBe(true);
    expect(refetchIntervalOf(qc, ID)).toBe(POLL_MS);

    status = 'ready';
    await waitFor(() => expect(result.current.data?.questions_status).toBe('ready'));
    expect(result.current.data?.questions?.length).toBeGreaterThan(0);
    expect(isJobCardInFlight(result.current.data)).toBe(false);
    expect(refetchIntervalOf(qc, ID)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const stopped = hits;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    expect(hits).toBe(stopped);
    unmount();
  });
});
