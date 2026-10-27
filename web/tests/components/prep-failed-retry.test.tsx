// @vitest-environment jsdom
/**
 * AC-09-9：步骤 1 失败展示 prep.failed，GET /quota 的 jobprep.used 不变；
 * 重新生成可点，再次成功后 used + 1。
 * prep-ui 已断言 prep.failed 的附录文案，这里不再比对那句文案。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient, type Quota } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

/**
 * 模块加载时 jobprep 账本是 used=0。此时 prep 的 GET /quota 会让给别的桩。
 * 先记一笔已结算次数，随后的 GET /quota 才返回这本账。
 */
const START_USED = 4;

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

type Jobprep = {
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
};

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

/** 不带场景头，读的就是页面用的 GET /quota。 */
async function jobprep(): Promise<Jobprep> {
  const body = await request<Quota>('get', '/quota');
  const item = body.items?.find((row) => row.key === 'jobprep_daily');
  if (
    !item ||
    item.used === undefined ||
    item.reserved === undefined ||
    item.limit === undefined ||
    item.remaining === undefined
  ) {
    throw new Error('GET /quota missing jobprep_daily');
  }
  return {
    used: item.used,
    reserved: item.reserved,
    limit: item.limit,
    remaining: item.remaining,
  };
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

async function failStep1() {
  mockPrep.setQuota({ used: START_USED, reserved: 0, limit: 10 });
  const before = await jobprep();
  const created = await request<PrepCard>('post', '/job-cards', {
    body: { title: '数仓开发', jd_text: JD },
  });
  if (!created.id) throw new Error('missing card id');
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: created.id },
    headers: { 'x-mock-scenario': 'step1_fail' },
  });
  const card = await poll(created.id);
  if (card.analyze_status !== 'failed' || card.phase !== 'failed') {
    throw new Error(`expected step1 failure, got ${card.analyze_status}/${card.phase}`);
  }
  sessionStorage.setItem('laoji.prep.card', created.id);
  return { before, card };
}

function failedMark() {
  return document.querySelector('[data-copy-key="prep.failed"]');
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-9 步骤 1 失败不扣次并可重新生成', () => {
  it('AC-09-9 步骤 1 失败展示 prep.failed，GET /quota 的 jobprep.used 不变', async () => {
    const { before } = await failStep1();
    const afterFail = await jobprep();
    expect(afterFail.used).toBe(before.used);
    expect(afterFail.used).toBe(START_USED);
    expect(afterFail.reserved).toBe(before.reserved);
    expect(afterFail.remaining).toBe(before.remaining);

    renderApp(<PrepApp pollMs={20} />);
    await waitFor(() => expect(failedMark()).toBeTruthy());
    expect(failedMark()?.getAttribute('data-cell')).toBe('J5');
    expect((failedMark()?.textContent ?? '').trim().length).toBeGreaterThan(0);
    expect(failedMark()?.closest('[data-testid="prep-stage"]')).toBeTruthy();
    expect(document.querySelector('[data-copy-key="prep.step_failed"]')).toBeNull();
    expect(screen.getByTestId('quota-left').textContent).toContain(
      `${afterFail.remaining}/${afterFail.limit}`,
    );
    expect(document.querySelector('[data-quota="jobprep_daily"]')?.textContent).toContain(
      `${afterFail.remaining}/${afterFail.limit}`,
    );
  });

  it('AC-09-9 步骤 1 失败后重新生成可点，且没有重试此步', async () => {
    await failStep1();
    renderApp(<PrepApp pollMs={20} />);
    const button = (await screen.findByTestId('generate')) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('重新生成');
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('AC-09-9 重新生成成功后 GET /quota 的 jobprep.used 加 1', async () => {
    const { before } = await failStep1();
    renderApp(<PrepApp pollMs={20} />);
    const button = (await screen.findByTestId('generate')) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);

    await waitFor(
      () => expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
      { timeout: 8000 },
    );
    expect(screen.getByTestId('breakdown')).toBeTruthy();
    expect(document.querySelector('[data-copy-key="prep.failed"]')).toBeNull();

    const after = await jobprep();
    expect(after.used).toBe(before.used + 1);
    expect(after.reserved).toBe(before.reserved);
    expect(after.remaining).toBe(before.remaining - 1);
    expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('generate').textContent).toContain('重新生成');
  });
});
