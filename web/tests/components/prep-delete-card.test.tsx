// @vitest-environment jsdom
/**
 * AC-09-39 删卡 UI（J18 → J20）。
 * 不重复 prep-ui 的合并用例（删较新的一张、mock 次数不退、再删光进空态、max=2 的新建按钮）。
 * 这里分开锁：切换器下一张 / 最后一张的上一张、S30、满 50 张后删 1 张可新建、已结算次数不退。
 * 和 PRD v2.7 不一致时用 it.fails 锁住，不改产品代码。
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

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。';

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

function select(id: string) {
  sessionStorage.setItem('laoji.prep.card', id);
}

/** 切换器按更新时间倒序。rank 0 是最新、排在最前。 */
function seedCard(title: string, rankFromNewest: number) {
  const at = Date.parse('2026-10-23T01:00:00Z') - rankFromNewest * 1000;
  return mockPrep.seed({
    title,
    company: null,
    updated_at: new Date(at).toISOString(),
  });
}

async function analyze(id: string) {
  await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: id } });
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

async function openSwitcher() {
  const button = await screen.findByTestId('switcher');
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  await screen.findByTestId('switcher-panel');
}

function switcherTitles() {
  const panel = screen.getByTestId('switcher-panel');
  return [...panel.querySelectorAll('button')]
    .filter((button) => button.getAttribute('data-testid') !== 'switcher-new')
    .map((button) => (button.textContent ?? '').trim());
}

function currentJob() {
  const spans = screen.getByTestId('switcher').querySelectorAll('span');
  return spans[1]?.textContent ?? '';
}

function highlightedTitle() {
  const row = screen.getByTestId('card-list').querySelector('li.bg-primary-soft');
  return row?.querySelector('span')?.textContent ?? '';
}

async function askDelete(id: string) {
  fireEvent.click(await screen.findByTestId(`menu-${id}`));
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  return screen.getByText(t('prep.delete_card_confirm'));
}

function acceptDelete() {
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-39 删除岗位卡', () => {
  it('AC-09-39 J18 确认删除后 J20 toast 为 prep.card_deleted，切换器切到下一张', async () => {
    seedCard('丙', 0);
    const mid = seedCard('乙', 1);
    seedCard('甲', 2);
    select(mid.id!);
    renderApp(<PrepApp pollMs={20} />);
    await openSwitcher();
    expect(switcherTitles()).toEqual(['丙', '乙', '甲']);
    await waitFor(() => expect(currentJob()).toBe('乙'));

    const note = await askDelete(mid.id!);
    expect(note.getAttribute('data-cell')).toBe('J18');
    expect(note.getAttribute('data-copy-key')).toBe('prep.delete_card_confirm');
    acceptDelete();

    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('prep.card_deleted');
    expect(toast.textContent).toBe(t('prep.card_deleted'));
    await waitFor(() => expect(screen.queryAllByText('乙')).toHaveLength(0));
    await waitFor(() => expect(currentJob()).toBe('甲'));
    expect(highlightedTitle()).toBe('甲');
    expect(switcherTitles()).toEqual(['丙', '甲']);
  });

  it('AC-09-39 删除切换器最后一张时切到上一张', async () => {
    seedCard('丙', 0);
    seedCard('乙', 1);
    const oldest = seedCard('甲', 2);
    select(oldest.id!);
    renderApp(<PrepApp pollMs={20} />);
    await openSwitcher();
    expect(switcherTitles()).toEqual(['丙', '乙', '甲']);
    await waitFor(() => expect(currentJob()).toBe('甲'));

    await askDelete(oldest.id!);
    acceptDelete();
    await waitFor(() => expect(screen.queryAllByText('甲')).toHaveLength(0));
    await waitFor(() => expect(currentJob()).toBe('乙'));
    expect(highlightedTitle()).toBe('乙');
    expect(switcherTitles()).toEqual(['丙', '乙']);
  });

  it('AC-09-39 删光岗位卡后进入 S30，文案为 prep.no_card', async () => {
    const only = seedCard('仅此一张', 0);
    select(only.id!);
    renderApp(<PrepApp pollMs={20} />);
    await askDelete(only.id!);
    acceptDelete();

    const empty = await screen.findByTestId('empty-cards');
    expect(empty.getAttribute('data-cell')).toBe('S30');
    const copy = screen.getByText(t('prep.no_card'));
    expect(copy.getAttribute('data-copy-key')).toBe('prep.no_card');
    await waitFor(() => expect(screen.queryAllByText('仅此一张')).toHaveLength(0));
    await waitFor(() => expect(currentJob()).toBe('还没有岗位卡'));
    expect(screen.queryByText(t('prep.job_cards_full'))).toBeNull();
  });

  it('AC-09-39 满 50 张显示 prep.job_cards_full，删掉 1 张后可以新建', async () => {
    const ids = mockPrep.seedCount(50);
    select(ids[0]!);
    renderApp(<PrepApp pollMs={20} />);
    await waitFor(() => {
      expect(screen.getByText('我的岗位卡 50 张')).toBeTruthy();
      expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(true);
    });
    const full = screen.getByText(t('prep.job_cards_full'));
    expect(full.getAttribute('data-cell')).toBe('J15');
    expect(full.getAttribute('data-copy-key')).toBe('prep.job_cards_full');
    await openSwitcher();
    expect((screen.getByTestId('switcher-new') as HTMLButtonElement).disabled).toBe(true);

    await askDelete(ids[0]!);
    acceptDelete();
    await waitFor(() => {
      expect(screen.getByText('我的岗位卡 49 张')).toBeTruthy();
      expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.queryByText(t('prep.job_cards_full'))).toBeNull();
    expect((screen.getByTestId('switcher-new') as HTMLButtonElement).disabled).toBe(false);
    expect(mockPrep.cardIds()).toHaveLength(49);

    fireEvent.click(screen.getByTestId('new-card'));
    const dialog = await screen.findByRole('dialog', { name: '新建岗位卡' });
    fireEvent.change(screen.getByLabelText('岗位名'), { target: { value: '补一张' } });
    fireEvent.change(screen.getByLabelText('JD'), { target: { value: JD } });
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    await waitFor(() => expect(screen.getByText('我的岗位卡 50 张')).toBeTruthy());
    expect(dialog.isConnected).toBe(false);
    expect(screen.getAllByText('补一张').length).toBeGreaterThan(0);
    expect(screen.getByText(t('prep.job_cards_full'))).toBeTruthy();
    expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(true);
    expect(mockPrep.cardIds()).toHaveLength(50);
  });

  it('AC-09-39 删除已结算的岗位卡不退回当日已用次数', async () => {
    seedCard('留下', 1);
    const spent = seedCard('已计次', 0);
    await analyze(spent.id!);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0, limit: 10 });
    select(spent.id!);
    renderApp(<PrepApp pollMs={20} />);

    const badge = await screen.findByText('岗位解析 今日剩余 9/10');
    expect(badge.getAttribute('data-quota')).toBe('jobprep_daily');
    await askDelete(spent.id!);
    acceptDelete();
    await waitFor(() => expect(screen.queryAllByText('已计次')).toHaveLength(0));
    expect(screen.getAllByText('留下').length).toBeGreaterThan(0);
    await waitFor(() => expect(currentJob()).toBe('留下'));
    expect(screen.getByText('岗位解析 今日剩余 9/10').getAttribute('data-quota')).toBe(
      'jobprep_daily',
    );
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0, limit: 10 });
  });
});
