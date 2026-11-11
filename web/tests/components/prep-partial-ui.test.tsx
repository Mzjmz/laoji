// @vitest-environment jsdom
/**
 * AC-09-40 / AC-09-17a：部分失败时 PrepApp 与 CardStage 的步骤展示。
 * 已成功的步骤内容保留；失败步显示 prep.step_failed 和「重试此步」；
 * 页签只有岗位拆解和简历匹配度，plan 为 skipped 或 ok 也不多出备战清单；重试只发失败步请求。
 * 和 PRD v2.7 不一致时用 it.fails 锁住，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardStage } from '@/components/prep/CardStage';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
const SUMMARY = '这个岗位要做离线数仓、任务开发和指标口径。';
const summaryRe = /离线数仓、任务开发和指标口径/;

const posts: string[] = [];

function watchRequest({ request: req }: { request: Request }) {
  if (req.method !== 'POST') return;
  const path = new URL(req.url).pathname;
  if (/\/job-cards\/[^/]+\/(breakdown|match|retry|questions)$/.test(path)) posts.push(path);
}

function actions(from = 0) {
  return posts.slice(from).map((path) => path.split('/').pop() ?? path);
}

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function renderApp(ui: ReactElement) {
  const qc = makeQueryClient();
  function Sink() {
    const toast = useToast();
    useEffect(() => {
      registerErrorSink({
        toast: (text, key) => toast(text, key),
        toLogin: () => {},
      });
    }, [toast]);
    return null;
  }
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <Sink />
        {ui}
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
  });
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

async function partial(scenario: string, over: Record<string, unknown> = {}) {
  const card = await create(over);
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: card.id! },
    headers: { 'x-mock-scenario': scenario },
  });
  const done = await poll(card.id!);
  sessionStorage.setItem('laoji.prep.card', card.id!);
  return done;
}

function failedCopyAndRetry() {
  expect(screen.getByText(t('prep.step_failed'))).toBeTruthy();
  const retry = screen.getByRole('button', { name: '重试此步' }) as HTMLButtonElement;
  expect(retry.disabled).toBe(false);
  return retry;
}

function expectOnlyPrepTabs() {
  const stage = screen.getByTestId('card-stage');
  const row = within(stage).getByTestId('tab-analysis').parentElement;
  expect(row).toBeTruthy();
  const labels = [...row!.children].map((node) => (node.textContent ?? '').trim());
  expect(labels).toEqual(['岗位拆解', '简历匹配度']);
  expect(within(stage).getByTestId('tab-match').textContent).toBe('简历匹配度');
  expect(screen.queryByTestId('step-plan')).toBeNull();
  expect(document.querySelector('[data-step="plan"]')).toBeNull();
  expect(screen.queryByRole('link', { name: '备战清单' })).toBeNull();
}

beforeEach(() => {
  posts.length = 0;
  sessionStorage.clear();
  server.events.on('request:start', watchRequest);
});
afterEach(() => {
  server.events.removeListener('request:start', watchRequest);
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-40 部分失败时保留成功步、失败步可重试、跳过步不可点', () => {
  it('AC-09-40 步骤 2 失败：拆解保留，失败步显示 prep.step_failed 和重试此步，步骤 3 未调用，计 0 次', async () => {
    const card = await partial('step2_fail');
    expect(card.analyze_status).toBe('partial');
    expect(card.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    expect(actions()).toEqual(['breakdown']);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });

    renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByTestId('prep-app')).toBeTruthy();
    expect(await screen.findByTestId('card-stage')).toBeTruthy();
    expect(await screen.findByText(summaryRe)).toBeTruthy();
    expect(screen.getByTestId('breakdown')).toBeTruthy();
    failedCopyAndRetry();
    expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('0');
    expect(screen.queryByTestId('checklist')).toBeNull();
    expect(screen.queryByTestId('quota-left')).toBeNull();
    expect(document.querySelector('[data-quota="jobprep_daily"]')?.textContent).toContain('9/10');
  });

  it('AC-09-40 步骤 3 失败：步骤 1 和 2 的内容保留，已计的 1 次不退，重试只打失败步且不再加次', async () => {
    const file = mockPrep.seedFile({ text: RESUME });
    await partial('step3_fail', { title: '清单失败', resume_file_id: file.id });
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    const beforeRetry = posts.length;

    const analysis = renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByText(summaryRe)).toBeTruthy();
    failedCopyAndRetry();
    analysis.unmount();

    renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain('86/100');
    const retry = (await screen.findByRole('button', { name: '重试此步' })) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(
      () => {
        expect(screen.queryByText(t('prep.generating'))).toBeNull();
        expect(screen.queryByText(t('prep.step_failed'))).toBeNull();
        expect(screen.getByTestId('checklist')).toBeTruthy();
      },
      { timeout: 8000 },
    );
    expect(screen.getByTestId('match-score').textContent ?? '').toContain('86/100');
    expect(actions(beforeRetry)).toEqual(['retry']);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
  });

  it('AC-09-40 重试步骤 2 只请求失败步，成功后自动跑步骤 3 并在此时计 1 次', async () => {
    const card = await partial('step2_fail', { title: '重试步骤2' });
    const beforeRetry = posts.length;
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByRole('button', { name: '重试此步' }));
    await waitFor(
      () => {
        expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100');
        expect(screen.queryByText(t('prep.step_failed'))).toBeNull();
      },
      { timeout: 8000 },
    );
    expect(screen.getByText(summaryRe)).toBeTruthy();
    expect(actions(beforeRetry)).toEqual(['retry']);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    const done = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(done.analyze_status).toBe('ready');
    expect(done.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expectOnlyPrepTabs();
    expect(done.breakdown?.summary).toBe(SUMMARY);
    expect((done.plan?.checklist ?? []).length).toBeGreaterThan(0);
  });

  it('AC-09-40 步骤 2 失败时页签没有备战清单，点页签行不发请求', async () => {
    await partial('step2_fail', { title: '跳过清单' });
    renderApp(<PrepApp pollMs={20} />);
    await screen.findByText(t('prep.step_failed'));
    expectOnlyPrepTabs();
    expect(screen.getByTestId('card-stage').textContent).not.toContain(t('prep.coming_soon'));
    expect(screen.queryByTestId('step-3')).toBeNull();
    const before = posts.length;
    const row = screen.getByTestId('tab-analysis').parentElement;
    if (row) fireEvent.click(row);
    expect(actions(before)).toEqual([]);
  });
});

describe('AC-09-17a 重试此步只打失败步，配额已满也不拦', () => {
  it('AC-09-17a CardStage 步骤 2 失败保留拆解和 prep.step_failed，配额已满时重试仍只打失败步', async () => {
    const card = await partial('step2_fail', { title: '额度已满' });
    mockPrep.setQuota({ used: 10, reserved: 1, limit: 10 });
    const beforeRetry = posts.length;
    renderApp(<CardStage id={card.id!} view="analysis" pollMs={20} />);
    expect(await screen.findByTestId('card-stage')).toBeTruthy();
    expect(await screen.findByText(summaryRe)).toBeTruthy();
    const retry = failedCopyAndRetry();
    fireEvent.click(retry);
    await waitFor(
      () => {
        expect(screen.getByTestId('generate')).toBeTruthy();
        expect(screen.queryByText(t('prep.generating'))).toBeNull();
        expect(screen.queryByText(t('prep.generating_update'))).toBeNull();
        expect(screen.queryByText(t('prep.step_failed'))).toBeNull();
        expect(screen.queryByTestId('inline-error')).toBeNull();
      },
      { timeout: 8000 },
    );
    expect(screen.getByText(summaryRe)).toBeTruthy();
    expect(actions(beforeRetry)).toEqual(['retry']);
    expect(mockPrep.reservation(card.id!)?.status).toBe('settled');
    expect(mockPrep.quota().reserved).toBe(0);
    expect(mockPrep.quota().used).toBe(11);
  });

  it('AC-09-17a 步骤 1 失败显示整单失败、没有重试此步，不计次', async () => {
    const card = await partial('step1_fail', { title: '步骤1失败' });
    expect(card.analyze_status).toBe('failed');
    expect(card.step_status).toEqual({ breakdown: 'failed', match: 'skipped', plan: 'skipped' });
    expect(actions()).toEqual(['breakdown']);
    renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByText(t('prep.failed'))).toBeTruthy();
    expect(screen.queryByText(t('prep.step_failed'))).toBeNull();
    expect(screen.queryByRole('button', { name: '重试此步' })).toBeNull();
    expect(screen.queryByTestId('breakdown')).toBeNull();
    expect(screen.getByTestId('card-stage')).toBeTruthy();
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    expect(mockPrep.reservation(card.id!)).toBeNull();
    expect(mockPrep.history(card.id!).some((row) => row.releaseReason === 'step1_failed')).toBe(
      true,
    );
  });
});
