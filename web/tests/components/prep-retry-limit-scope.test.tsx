// @vitest-environment jsdom
/**
 * AC-09-43：点「重试此步」若返回 429 RETRY_LIMIT，按 details.scope 选附录 F 文案，且不调用模型。
 *
 * PRD v2.7 / openapi 只规定 scope=card|user：
 *   card → prep.retry_limit_card，user → prep.retry_limit_user。
 * 附录 F 已删除 prep.retry_limit（由 prep.retry_limit_card 替换）。
 * scope=step 与缺 scope 不是契约取值。产品对非 user 落到 prep.retry_limit_card，
 * 429 在模型调用之前返回。这里锁 PRD，不把已删除的 key 写成期望文案。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardStage } from '@/components/prep/CardStage';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

const MODEL_EVENTS = new Set([
  'jd_analyze_step_retry',
  'jd_analyze_done',
  'jd_analyze_fail',
  'jd_analyze_step_fail',
]);

const posts: string[] = [];

function watchRequest({ request: req }: { request: Request }) {
  if (req.method !== 'POST') return;
  const path = new URL(req.url).pathname;
  if (/\/job-cards\/[^/]+\/(breakdown|match|retry|questions)$/.test(path)) posts.push(path);
  if (/\/(llm|chat\/completions|embeddings|models)(\/|$)/.test(path)) posts.push(path);
}

function actions(from = 0) {
  return posts.slice(from).map((path) => path.split('/').pop() ?? path);
}

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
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

function renderStage(ui: ReactElement) {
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

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

/** 步骤 2 失败，phase=awaiting_retry，「重试此步」可点。模型还没因这次点击被调用。 */
async function awaitingRetry() {
  const created = await request<PrepCard>('post', '/job-cards', {
    body: { title: '数仓开发', jd_text: JD },
  });
  if (!created.id) throw new Error('missing card id');
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: created.id },
    headers: { 'x-mock-scenario': 'step2_fail' },
  });
  const card = await poll(created.id);
  if (card.phase !== 'awaiting_retry') {
    throw new Error(`expected awaiting_retry, got ${card.phase}`);
  }
  return card;
}

/** 产品 mock 不会发出 step 或缺 scope。只回 429，不推进生成。 */
function stubRetry(details: Record<string, unknown>) {
  server.use(
    http.post('*/api/v1/job-cards/:jobCardId/retry', () =>
      HttpResponse.json(
        { code: 'RETRY_LIMIT', message: 'RETRY_LIMIT', details, request_id: 'mock' },
        { status: 429 },
      ),
    ),
  );
}

async function clickRetry(id: string) {
  renderStage(<CardStage id={id} view="analysis" pollMs={20} />);
  const retry = (await screen.findByRole('button', { name: '重试此步' })) as HTMLButtonElement;
  expect(retry.disabled).toBe(false);
  const from = posts.length;
  const eventsBefore = mockPrep.events().length;
  const quotaBefore = mockPrep.quota();
  fireEvent.click(retry);
  return { from, eventsBefore, quotaBefore };
}

async function expectLimitCopy(key: CopyKey, snap: Awaited<ReturnType<typeof clickRetry>>) {
  const inline = await screen.findByTestId('inline-error');
  expect(inline.getAttribute('data-copy-key')).toBe(key);
  expect(inline.textContent).toBe(t(key));
  expect(document.querySelector('[data-copy-key="prep.retry_limit"]')).toBeNull();
  expect(actions(snap.from)).toEqual(['retry']);
  expect(
    mockPrep
      .events()
      .slice(snap.eventsBefore)
      .some((ev) => MODEL_EVENTS.has(ev.name)),
  ).toBe(false);
  expect(mockPrep.quota()).toEqual(snap.quotaBefore);
  expect(screen.queryByText(t('prep.generating'))).toBeNull();
  expect(screen.getByRole('button', { name: '重试此步' })).toBeTruthy();
}

beforeEach(() => {
  posts.length = 0;
  sessionStorage.clear();
  server.events.on('request:start', watchRequest);
});

afterEach(() => {
  server.events.removeListener('request:start', watchRequest);
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-43 RETRY_LIMIT 的 scope 选文案且不调用模型', () => {
  it('AC-09-43 scope=step 的 429 RETRY_LIMIT 显示 prep.retry_limit_card 且不调用模型', async () => {
    const card = await awaitingRetry();
    stubRetry({ scope: 'step' });
    const snap = await clickRetry(card.id!);
    await expectLimitCopy('prep.retry_limit_card', snap);
    const again = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(again.phase).toBe('awaiting_retry');
    expect(again.analyze_status).not.toBe('generating');
  });

  it('AC-09-43 scope=card 的 429 RETRY_LIMIT 显示 prep.retry_limit_card 且不调用模型', async () => {
    const card = await awaitingRetry();
    mockPrep.setRetryCounts({ cardId: card.id!, card: 3 });
    const snap = await clickRetry(card.id!);
    await expectLimitCopy('prep.retry_limit_card', snap);
    expect(
      mockPrep
        .events()
        .slice(snap.eventsBefore)
        .some((ev) => ev.name === 'prep_retry_limit' && ev.props.scope === 'card'),
    ).toBe(true);
    await waitFor(() => {
      expect(document.querySelector('[data-cell="J16a"]')?.getAttribute('data-copy-key')).toBe(
        'prep.retry_limit_card',
      );
    });
    const again = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(again.phase).toBe('awaiting_retry');
    expect(again.notice).toBe('retry_limit_card');
  });

  it('AC-09-43 scope=user 的 429 RETRY_LIMIT 显示 prep.retry_limit_user 且不调用模型', async () => {
    const card = await awaitingRetry();
    mockPrep.setRetryCounts({ user: 10 });
    const snap = await clickRetry(card.id!);
    await expectLimitCopy('prep.retry_limit_user', snap);
    expect(
      mockPrep
        .events()
        .slice(snap.eventsBefore)
        .some((ev) => ev.name === 'prep_retry_limit' && ev.props.scope === 'user'),
    ).toBe(true);
    await waitFor(() => {
      expect(document.querySelector('[data-cell="J16b"]')?.getAttribute('data-copy-key')).toBe(
        'prep.retry_limit_user',
      );
    });
    const again = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(again.phase).toBe('awaiting_retry');
    expect(again.notice).toBe('retry_limit_user');
  });

  it('AC-09-43 缺少 scope 的 429 RETRY_LIMIT 显示 prep.retry_limit_card 且不调用模型', async () => {
    const card = await awaitingRetry();
    stubRetry({});
    const snap = await clickRetry(card.id!);
    await expectLimitCopy('prep.retry_limit_card', snap);
    const again = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(again.phase).toBe('awaiting_retry');
    expect(again.analyze_status).not.toBe('generating');
  });
});
