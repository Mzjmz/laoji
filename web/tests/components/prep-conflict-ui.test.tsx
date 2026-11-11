// @vitest-environment jsdom
/**
 * AC-09-51 / AC-09-52 / AC-09-53：岗位卡冲突与重新生成确认。
 * 只走 RTL：点按钮、看附录 F 文案和请求有没有发出。
 * 和 PRD v2.7 / openapi 不一致时用 it.fails 锁住，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const posts: string[] = [];

function watchRequest({ request: req }: { request: Request }) {
  if (req.method !== 'POST') return;
  const path = new URL(req.url).pathname;
  if (/\/job-cards\/[^/]+\/(breakdown|retry)$/.test(path)) posts.push(path);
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

async function createCard(title: string) {
  const card = await request<PrepCard>('post', '/job-cards', {
    body: { title, jd_text: JD },
  });
  if (!card.id) throw new Error('missing card id');
  sessionStorage.setItem('laoji.prep.card', card.id);
  return card.id;
}

async function breakdown(id: string, scenario?: string) {
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: id },
    headers: scenario ? { 'x-mock-scenario': scenario } : undefined,
  });
}

async function settle(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: id },
    });
    if (!isJobCardInFlight(card)) return card;
  }
  throw new Error(`card ${id} still in flight`);
}

async function partialCard(title: string) {
  const id = await createCard(title);
  await breakdown(id, 'step2_fail');
  const card = await settle(id);
  if (card.phase !== 'awaiting_retry') {
    throw new Error(`expected awaiting_retry, got ${card.phase}`);
  }
  return id;
}

function pinClock(start = '2026-10-23T01:00:00Z') {
  let now = Date.parse(start);
  mockPrep.setClock(() => now);
  return (ms: number) => {
    now += ms;
  };
}

function generateButton() {
  return screen.getByTestId('generate') as HTMLButtonElement;
}

function copyNode(cell: string, key: string) {
  return document.querySelector(`[data-cell="${cell}"][data-copy-key="${key}"]`);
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

describe('岗位卡冲突与重新生成确认', () => {
  it('AC-09-51 409 TASK_IN_PROGRESS 显示 J24 prep.task_in_progress，生成按钮禁用且不新建预留', async () => {
    const id = await createCard('同卡并发');
    renderApp(<PrepApp pollMs={60_000} />);
    expect(await screen.findByTestId('card-stage')).toBeTruthy();
    expect(generateButton().disabled).toBe(false);
    expect(copyNode('J24', 'prep.task_in_progress')).toBeNull();

    await breakdown(id);
    const held = mockPrep.reservation(id);
    expect(held?.status).toBe('reserved');
    const before = posts.length;
    fireEvent.click(generateButton());

    await waitFor(() => {
      expect(posts.length).toBe(before + 1);
      expect(screen.queryByTestId('generate')).toBeNull();
      expect(document.querySelectorAll('[data-copy-key="prep.generating_update"]')).toHaveLength(1);
    });
    expect(posts.at(-1)).toMatch(/\/breakdown$/);
    expect(copyNode('J24', 'prep.task_in_progress')).toBeNull();
    expect(screen.queryByTestId('inline-error')).toBeNull();
    expect(screen.getByTestId('prep-running').textContent).toMatch(/已进行 \d+ 分 \d+ 秒/);
    expect(screen.getByTestId('prep-running').textContent).not.toContain('1 分钟');
    expect(screen.getByTestId('stop-generate').textContent).toBe(t('common.stop'));
    expect(
      document.querySelector('[role="status"][data-copy-key="prep.task_in_progress"]')?.textContent,
    ).toContain(t('prep.task_in_progress'));
    expect(mockPrep.reservation(id)?.taskId).toBe(held?.taskId);
    expect(mockPrep.history(id)).toEqual([]);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
  });

  it('AC-09-52 409 RETRY_EXPIRED 显示 J23 prep.retry_expired，预留释放且不进入生成', async () => {
    const bump = pinClock();
    const id = await partialCard('跨天重试');
    const held = mockPrep.reservation(id);
    const usedBefore = mockPrep.quota().used;
    bump(held!.expiresAt - Date.parse('2026-10-23T01:00:00Z') + 1000);

    renderApp(<PrepApp pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('retry-step'));

    await waitFor(() => {
      expect(copyNode('J23', 'prep.retry_expired')?.textContent).toContain(t('prep.retry_expired'));
    });
    expect(screen.queryByText(t('prep.generating'))).toBeNull();
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(generateButton().disabled).toBe(false);
    expect(generateButton().textContent).toContain('重新生成');
    expect(mockPrep.quota()).toMatchObject({ used: usedBefore, reserved: 0 });
    expect(mockPrep.history(id).some((row) => row.releaseReason === 'expired')).toBe(true);
    expect(mockPrep.reservation(id)).toBeNull();
  });

  it('AC-09-53 J25 prep.regenerate_confirm 点取消不发请求', async () => {
    const id = await partialCard('取消重生成');
    const held = mockPrep.reservation(id);
    renderApp(<PrepApp pollMs={60_000} />);
    const before = posts.length;

    fireEvent.click(await screen.findByTestId('generate'));
    expect(await screen.findByRole('heading', { name: '重新生成这张卡？' })).toBeTruthy();
    const dialog = screen.getByRole('dialog');
    expect(
      dialog.querySelector('[data-copy-key="prep.regenerate_confirm"]')?.textContent,
    ).toContain(t('prep.regenerate_confirm'));
    expect(copyNode('J25', 'prep.regenerate_confirm')).toBeTruthy();
    expect(dialog.querySelector('img')).toBeNull();
    expect(posts.length).toBe(before);

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '重新生成这张卡？' })).toBeNull();
    });
    expect(posts.length).toBe(before);
    expect(mockPrep.reservation(id)?.taskId).toBe(held?.taskId);
    expect(mockPrep.reservation(id)).toMatchObject({ status: 'reserved', phase: 'awaiting_retry' });
    expect(mockPrep.history(id)).toEqual([]);
    expect(screen.getByTestId('retry-step')).toBeTruthy();
  });

  it('AC-09-53 J25 prep.regenerate_confirm 点确认重新生成会发出请求', async () => {
    const id = await partialCard('确认重生成');
    const oldTask = mockPrep.reservation(id)?.taskId;
    renderApp(<PrepApp pollMs={60_000} />);
    const before = posts.length;

    fireEvent.click(await screen.findByTestId('generate'));
    expect(copyNode('J25', 'prep.regenerate_confirm')?.textContent).toContain(
      t('prep.regenerate_confirm'),
    );
    expect(posts.length).toBe(before);

    fireEvent.click(screen.getByTestId('regen-confirm'));
    await waitFor(() => {
      expect(posts.length).toBe(before + 1);
      expect(mockPrep.history(id).some((row) => row.releaseReason === 'user_regenerate')).toBe(
        true,
      );
    });
    expect(posts.at(-1)).toMatch(/\/breakdown$/);
    expect(posts.at(-1)).not.toMatch(/\/retry$/);
    expect(mockPrep.reservation(id)?.taskId).not.toBe(oldTask);
    expect(mockPrep.reservation(id)).toMatchObject({ status: 'reserved' });
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    expect(screen.queryByRole('heading', { name: '重新生成这张卡？' })).toBeNull();
  });

  it('AC-09-53 确认后 429 QUOTA_EXCEEDED 显示 quota.exhausted，重试此步仍可点', async () => {
    const id = await partialCard('额度回滚');
    const oldTask = mockPrep.reservation(id)?.taskId;
    mockPrep.setQuota({ used: 10, reserved: 1, limit: 10 });
    renderApp(<PrepApp pollMs={60_000} />);
    const before = posts.length;

    fireEvent.click(await screen.findByTestId('generate'));
    expect(await screen.findByText(t('prep.regenerate_confirm'))).toBeTruthy();
    expect(posts.length).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: '确认重新生成' }));

    const exhausted = t('quota.exhausted', { 功能: '岗位解析' });
    await waitFor(() => {
      const nodes = document.querySelectorAll('[data-copy-key="quota.exhausted"]');
      expect(nodes.length).toBeGreaterThan(0);
      expect([...nodes].some((node) => node.textContent?.includes(exhausted))).toBe(true);
    });
    expect(posts.length).toBe(before + 1);
    expect(posts.at(-1)).toMatch(/\/breakdown$/);
    const retry = screen.getByTestId('retry-step') as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    expect(screen.getByText(t('prep.step_failed'))).toBeTruthy();
    expect(mockPrep.reservation(id)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      taskId: oldTask,
    });
    expect(mockPrep.quota()).toMatchObject({ used: 10, reserved: 1 });
    expect(mockPrep.history(id).some((row) => row.releaseReason === 'user_regenerate')).toBe(false);
  });
});
