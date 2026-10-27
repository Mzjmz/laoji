// @vitest-environment jsdom
/**
 * AC-09-47：甲、乙两张岗位卡共用一份简历。
 * 删甲只去掉甲，乙的分析和共享简历还在。删简历必须先出现
 * prep.resume_delete_confirm（PRD v2.7 / openapi 的 J22；J17 是 prep.resume_pending），
 * 确认后 DELETE /files/{id} 返回 204，两卡 resume_file_id 为空，resume_snapshot 逐字不变，匹配卡仍在。
 * 和 PRD v2.7 / openapi 不一致时用 it.fails 锁住，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { resumeLibrary } from '@/lib/prep/resumes';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
const CONFIRM_KEY = 'prep.resume_delete_confirm' as const;

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep/match',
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

type DeleteHit = { url: string; status: number };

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

function watchFileDeletes() {
  const hits: DeleteHit[] = [];
  const orig = globalThis.fetch;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const res = await orig(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method === 'DELETE' && url.includes('/files/')) hits.push({ url, status: res.status });
    return res;
  });
  return {
    hits,
    stop() {
      spy.mockRestore();
    },
  };
}

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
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

async function load(id: string) {
  return request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
}

function analysisOf(card: PrepCard) {
  return JSON.stringify({ breakdown: card.breakdown, match: card.match });
}

function select(id: string) {
  sessionStorage.setItem('laoji.prep.card', id);
}

async function sharedPair() {
  const file = mockPrep.seedFile({ filename: 'shared.txt', text: RESUME });
  resumeLibrary.note({ id: file.id, filename: 'shared.txt', purpose: 'resume' });
  const a = await analyze((await create({ title: '甲', resume_file_id: file.id })).id!);
  const b = await analyze((await create({ title: '乙', resume_file_id: file.id })).id!);
  return {
    file,
    a,
    b,
    snapA: mockPrep.snapshot(a.id!),
    snapB: mockPrep.snapshot(b.id!),
    analysisA: analysisOf(a),
    analysisB: analysisOf(b),
  };
}

function listItem(title: string) {
  const item = within(screen.getByTestId('card-list')).getByText(title).closest('li');
  if (!item) throw new Error(`列表里没有${title}`);
  return item;
}

async function openResumeConfirm(cardId: string) {
  fireEvent.click(await screen.findByTestId(`menu-${cardId}`));
  fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: '编辑' }));
  fireEvent.click(await screen.findByRole('button', { name: '删除简历' }));
  return screen.getByRole('dialog', { name: '删除这份简历？' });
}

let stopWatch: (() => void) | null = null;

beforeEach(() => {
  sessionStorage.clear();
  mockPrep.setUploadEnabled(true);
});

afterEach(() => {
  stopWatch?.();
  stopWatch = null;
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-47 共享简历删除', () => {
  it('AC-09-47 删卡甲后乙仍可见，共享简历、乙的快照和匹配卡都还在', async () => {
    const { file, a, b, snapA, snapB, analysisB } = await sharedPair();
    expect(snapA).toBe(RESUME);
    expect(snapB).toBe(RESUME);
    const watch = watchFileDeletes();
    stopWatch = watch.stop;
    select(a.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect(await screen.findByText('面试准备 · 甲')).toBeTruthy();
    expect(screen.getByTestId('match-score').textContent).toContain(`${a.match?.score}/100`);

    fireEvent.click(screen.getByTestId(`menu-${a.id}`));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: '删除' }));
    const dialog = screen.getByRole('dialog', { name: '删除「甲」岗位卡？' });
    expect(within(dialog).getByText(t('prep.delete_card_confirm'))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));

    expect(await screen.findByText('面试准备 · 乙')).toBeTruthy();
    expect(within(screen.getByTestId('card-list')).queryByText('甲')).toBeNull();
    expect(listItem('乙').className).toContain('bg-primary-soft');
    expect(screen.getByTestId('match-panel')).toBeTruthy();
    expect(screen.getByTestId('match-score').textContent).toContain(`${b.match?.score}/100`);
    expect(screen.getByText('Hive 与离线开发')).toBeTruthy();
    expect(watch.hits).toEqual([]);

    const kept = await load(b.id!);
    expect(kept.resume_file_id).toBe(file.id);
    expect(analysisOf(kept)).toBe(analysisB);
    expect(mockPrep.snapshot(b.id!)).toBe(snapB);
    expect(mockPrep.snapshot(a.id!)).toBeNull();
    expect(mockPrep.file(file.id!)?.resume_text_redacted).toBe(RESUME);
    expect(mockPrep.file(file.id!)?.resume_deleted_at).toBeNull();
    await expect(load(a.id!)).rejects.toMatchObject({ status: 404 });
  });

  it('AC-09-47 未确认 prep.resume_delete_confirm 之前不发 DELETE /files/{id}', async () => {
    const { file, a, b, snapA, snapB } = await sharedPair();
    const watch = watchFileDeletes();
    stopWatch = watch.stop;
    select(b.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    const dialog = await openResumeConfirm(b.id!);
    const copy = dialog.querySelector(`[data-copy-key="${CONFIRM_KEY}"]`);
    expect(copy?.getAttribute('data-cell')).toBe('J22');
    expect(copy?.textContent).toBe(t(CONFIRM_KEY));
    expect(watch.hits).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除这份简历？' })).toBeNull(),
    );
    expect(watch.hits).toEqual([]);
    expect(mockPrep.file(file.id!)?.resume_text_redacted).toBe(RESUME);
    expect(mockPrep.snapshot(a.id!)).toBe(snapA);
    expect(mockPrep.snapshot(b.id!)).toBe(snapB);
    expect((await load(a.id!)).resume_file_id).toBe(file.id);
    expect((await load(b.id!)).resume_file_id).toBe(file.id);
    expect(screen.getByRole('button', { name: '删除简历' })).toBeTruthy();
  });

  it('AC-09-47 确认后 DELETE /files/{id} 返回 204，两卡 resume_file_id 为空且快照逐字不变', async () => {
    const { file, a, b, snapA, snapB, analysisA, analysisB } = await sharedPair();
    const watch = watchFileDeletes();
    stopWatch = watch.stop;
    select(b.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    const dialog = await openResumeConfirm(b.id!);
    expect(watch.hits).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(watch.hits).toHaveLength(1));
    expect(watch.hits[0]).toEqual({
      url: expect.stringContaining(`/files/${file.id}`),
      status: 204,
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除这份简历？' })).toBeNull(),
    );

    const nextA = await load(a.id!);
    const nextB = await load(b.id!);
    expect(nextA.resume_file_id).toBeNull();
    expect(nextB.resume_file_id).toBeNull();
    expect(mockPrep.snapshot(a.id!)).toBe(snapA);
    expect(mockPrep.snapshot(b.id!)).toBe(snapB);
    expect(mockPrep.snapshot(a.id!)).toBe(mockPrep.snapshot(b.id!));
    expect(analysisOf(nextA)).toBe(analysisA);
    expect(analysisOf(nextB)).toBe(analysisB);
    const stored = mockPrep.file(file.id!);
    expect(stored?.resume_text_redacted).toBeNull();
    expect(stored?.file_deleted_at).toBeTruthy();
    expect(stored?.resume_deleted_at).toBeTruthy();
    expect(within(screen.getByTestId('card-list')).getByText('甲')).toBeTruthy();
    expect(within(screen.getByTestId('card-list')).getByText('乙')).toBeTruthy();

    await request('delete', '/files/{fileId}', { params: { fileId: file.id! } });
    expect(watch.hits).toHaveLength(2);
    expect(watch.hits[1]?.status).toBe(204);
    expect(mockPrep.snapshot(a.id!)).toBe(snapA);
    expect(mockPrep.snapshot(b.id!)).toBe(snapB);
  });

  it('AC-09-47 删简历后甲和乙的匹配卡仍显示原来的分数和优势', async () => {
    const { a, b } = await sharedPair();
    select(b.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain(
      `${b.match?.score}/100`,
    );
    const dialog = await openResumeConfirm(b.id!);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除这份简历？' })).toBeNull(),
    );
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '编辑岗位卡' })).getByRole('button', {
        name: '取消',
      }),
    );

    expect(await screen.findByTestId('match-panel')).toBeTruthy();
    expect(screen.getByText('面试准备 · 乙')).toBeTruthy();
    expect(screen.getByTestId('match-score').textContent).toContain(`${b.match?.score}/100`);
    expect(screen.getByText('Hive 与离线开发')).toBeTruthy();
    expect(screen.getByText('匹配优势')).toBeTruthy();

    fireEvent.click(within(listItem('甲')).getByRole('button', { name: /甲/ }));
    expect(await screen.findByText('面试准备 · 甲')).toBeTruthy();
    expect(screen.getByTestId('match-panel')).toBeTruthy();
    expect(screen.getByTestId('match-score').textContent).toContain(`${a.match?.score}/100`);
    expect(screen.getByText('Hive 与离线开发')).toBeTruthy();
  });

  it('AC-09-47 删简历后新建岗位卡的下拉不再列出这份简历', async () => {
    const { file, b } = await sharedPair();
    select(b.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    const dialog = await openResumeConfirm(b.id!);
    expect(within(dialog).getByText(t(CONFIRM_KEY))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));
    const editor = await screen.findByRole('dialog', { name: '编辑岗位卡' });
    await waitFor(() => {
      const current = within(editor).getByLabelText('已有简历') as HTMLSelectElement;
      expect([...current.options].map((option) => option.text)).toEqual(['不选简历']);
    });
    expect(within(editor).queryByRole('button', { name: '删除简历' })).toBeNull();
    fireEvent.click(within(editor).getByRole('button', { name: '取消' }));

    fireEvent.click(await screen.findByTestId('new-card'));
    const created = await screen.findByRole('dialog', { name: '新建岗位卡' });
    const resumeSelect = within(created).getByLabelText('已有简历') as HTMLSelectElement;
    expect([...resumeSelect.options].map((option) => option.text)).toEqual(['不选简历']);
    expect([...resumeSelect.options].map((option) => option.value)).toEqual(['']);
    expect(created.textContent).not.toContain('shared.txt');
    expect(created.textContent).not.toContain(file.id);
    expect(resumeLibrary.list()).toEqual([]);
  });
});
