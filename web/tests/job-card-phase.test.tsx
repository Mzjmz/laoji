// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { request } from '@/lib/api/client';
import {
  canRetryJobCard,
  isJobCardInFlight,
  makeQueryClient,
  qk,
  useJobCardAction,
  type JobCard,
} from '@/lib/api/hooks';
describe('岗位卡 phase 重试门闩', () => {
  it('只有 awaiting_retry 为 true', () => {
    expect(canRetryJobCard({ phase: 'awaiting_retry' })).toBe(true);
    for (const phase of ['running', 'done', 'failed'] as const) {
      expect(canRetryJobCard({ phase })).toBe(false);
    }
    expect(canRetryJobCard(null)).toBe(false);
    expect(canRetryJobCard(undefined)).toBe(false);
  });

  it('缓存不是 awaiting_retry 时不请求 /retry', async () => {
    const qc = makeQueryClient();
    qc.setQueryData(qk.jobCard('c1'), { phase: 'running' });
    const spy = vi.spyOn(globalThis, 'fetch');
    const { result } = renderHook(() => useJobCardAction('c1', 'retry'), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    await expect(result.current.mutateAsync()).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
    });
    expect(spy.mock.calls.some((c) => String(c[0]).includes('/retry'))).toBe(false);
    spy.mockRestore();
  });

  it('awaiting_retry 时才发出 /retry，受理后 phase=running', async () => {
    const created = await request<JobCard>('post', '/job-cards', { body: {} });
    await request('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: created.id! },
      headers: { 'x-mock-scenario': 'step2_fail' },
    });
    let card = created;
    for (let i = 0; i < 10; i++) {
      card = await request<JobCard>('get', '/job-cards/{jobCardId}', {
        params: { jobCardId: created.id! },
      });
      if (!isJobCardInFlight(card)) break;
    }
    expect(card.phase).toBe('awaiting_retry');
    const qc = makeQueryClient();
    qc.setQueryData(qk.jobCard(created.id!), card);
    const { result } = renderHook(() => useJobCardAction(created.id!, 'retry'), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    const updated = await result.current.mutateAsync();
    expect(updated.phase).toBe('running');
    expect(canRetryJobCard(updated)).toBe(false);
  });
});
