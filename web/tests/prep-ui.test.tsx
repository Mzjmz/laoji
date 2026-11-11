// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { PREP_CELL_IDS, PrepStateBoard } from '@/components/prep/StateCells';
import { POSE_ASSET } from '@/components/ui/Xiaoji';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import QuestionsPage from '@/app/prep/questions/page';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import type { PrepCard } from '@/lib/prep/types';
import { _queue, _resetTrack } from '@/lib/track';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';

const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: nav.replace, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(nav.search),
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
async function analyze(id: string, scenario?: string) {
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: id },
    headers: scenario ? { 'x-mock-scenario': scenario } : undefined,
  });
  return poll(id);
}
function upload(name = 'cv.txt') {
  return mockPrep.seedFile({ filename: name, text: RESUME });
}
function select(id: string) {
  sessionStorage.setItem('laoji.prep.card', id);
}
function pinClock(start = '2026-10-23T01:00:00Z') {
  let now = Date.parse(start);
  mockPrep.setClock(() => now);
  return (ms: number) => {
    now += ms;
  };
}

beforeEach(() => {
  sessionStorage.clear();
  _resetTrack();
  nav.search = '';
  nav.replace.mockClear();
});
afterEach(() => {
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('面试准备页面', () => {
  it('AC-09-1 JD 49 字拦截，50 字可提交', async () => {
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('empty-new'));
    const dialog = await screen.findByTestId('card-dialog');
    expect(dialog.querySelector('[data-copy-key="prep.cross_border"]')?.textContent).toContain(
      '了解更多',
    );
    expect(dialog.querySelector('a')?.getAttribute('href')).toBe('/help');
    expect(dialog.querySelector('[data-role="mini"]')).toBeTruthy();
    expect(dialog.querySelector('[data-pose]')).toBeNull();
    fireEvent.change(screen.getByLabelText('岗位名'), { target: { value: '数据开发' } });
    fireEvent.change(screen.getByLabelText('JD'), { target: { value: '岗'.repeat(49) } });
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    expect(await screen.findByText(t('prep.jd_too_short'))).toBeTruthy();
    expect(mockPrep.cardIds()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('JD'), { target: { value: '岗'.repeat(50) } });
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getAllByText('数据开发').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('step-2')).toBeNull();
    expect(screen.getByTestId('steps-locked').textContent).toBe(t('prep.steps_locked'));
    expect(document.body.textContent).not.toContain('清单都 ready');
    expect(document.body.textContent).not.toContain('二期');
  });

  it('AC-09-2 生成核心解读、硬软技能和三条发展线，进度 100', async () => {
    const card = await create();
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    expect(await screen.findByText(t('prep.generating_update'))).toBeTruthy();
    expect(document.body.textContent).not.toContain('大约需要 1 分钟');
    await waitFor(() => expect(screen.getByTestId('breakdown')).toBeTruthy(), { timeout: 8000 });
    expect(screen.getAllByText(/硬实力/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/软实力/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('career-paths').querySelectorAll('li')).toHaveLength(3);
    await waitFor(() =>
      expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
    );
    expect(mockPrep.quota().used).toBe(1);
    expect(mockPrep.events().some((ev) => ev.name === 'jd_analyze_done')).toBe(true);
    expect(JSON.stringify(mockPrep.events())).not.toContain('Hive SQL');
  });

  it('AC-09-5a 自述或知识库命中只显示未上传简历，不显示低置信度', async () => {
    const selfCard = await create({ self_intro: '做过离线数仓和指标口径' });
    await analyze(selfCard.id!);
    select(selfCard.id!);
    const first = renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain('58/100');
    expect(screen.getByText(t('prep.match_no_resume'))).toBeTruthy();
    expect(screen.queryByText(t('prep.match_low_conf'))).toBeNull();
    expect(screen.getByTestId('prep-stage').querySelector('[data-pose]')).toBeNull();
    first.unmount();

    mockPrep.setKbHit(true);
    const kb = await create({ title: '知识库卡' });
    await analyze(kb.id!);
    select(kb.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain('64/100');
    expect(screen.getByText(t('prep.match_no_resume'))).toBeTruthy();
    expect(screen.queryByText(t('prep.match_low_conf'))).toBeNull();
  });

  it('AC-09-5b 无简历匹配卡显示上传简历，点击打开简历字段', async () => {
    const card = await create({ self_intro: '做过离线数仓和指标口径' });
    await analyze(card.id!);
    select(card.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    fireEvent.click(await screen.findByTestId('upload-resume'));
    expect(await screen.findByTestId('resume-field')).toBeTruthy();
    expect(screen.getByText(t('prep.upload_hint'))).toBeTruthy();
  });

  it('AC-09-6 无简历无自述无知识库时显示匹配引导，押题格标通用题', async () => {
    const card = await create();
    await analyze(card.id!);
    select(card.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect(await screen.findByText(t('prep.match_guide'))).toBeTruthy();
    expect(screen.queryByTestId('match-score')).toBeNull();
    expect(screen.getByRole('button', { name: '上传简历' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '写自述' })).toBeTruthy();
    const record = screen.getByRole('link', { name: '去记录' });
    const recordHref = record.getAttribute('href') ?? '';
    const recordQuery = new URLSearchParams(recordHref.split('?')[1] ?? '');
    expect(recordQuery.get('job_card_id')).toBe(card.id);
    expect(recordQuery.has('checklist_item_id')).toBe(false);
    expect(recordQuery.has('space_id')).toBe(false);
    expect(recordQuery.has('category_id')).toBe(false);
    expect(screen.getByTestId('prep-stage').querySelector('img')).toBeNull();
    nav.search = recordHref.split('?')[1] ?? '';
    renderApp(
      <KnowledgeShell>
        <KnowledgeNewPage />
      </KnowledgeShell>,
    );
    const back = await screen.findByTestId('prep-return');
    expect(back.textContent).toBe('面试准备');
    expect(back.getAttribute('href')).toBe(`/prep/match?job_card_id=${card.id}`);
    expect(
      new URLSearchParams((back.getAttribute('href') ?? '').split('?')[1] ?? '').has(
        'checklist_item_id',
      ),
    ).toBe(false);
  });

  it('AC-09-8 勾选刷新后仍在，去补笔记预填空间和分类', async () => {
    const card = await create();
    await analyze(card.id!);
    select(card.id!);
    const first = renderApp(<PrepApp view="match" pollMs={20} />);
    const box = (await screen.findAllByTestId(/^check-/))[0]!;
    const itemId = box.getAttribute('data-testid')?.replace('check-', '') ?? '';
    fireEvent.click(box);
    await waitFor(() =>
      expect((screen.getByTestId(`check-${itemId}`) as HTMLInputElement).checked).toBe(true),
    );
    expect(_queue().some((ev) => ev.name === 'checklist_item_check')).toBe(true);
    first.unmount();
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect(((await screen.findByTestId(`check-${itemId}`)) as HTMLInputElement).checked).toBe(true);
    const link = screen.getByTestId(`to-note-${itemId}`);
    const noteQuery = new URLSearchParams((link.getAttribute('href') ?? '').split('?')[1] ?? '');
    expect(noteQuery.get('space_id')).toBeNull();
    expect(noteQuery.get('category_id')).toBeNull();
    expect(noteQuery.get('target_category_id')).toBe(PREP_CATEGORY_ID);
    expect(noteQuery.get('checklist_item_id')).toBe(itemId);
    expect(noteQuery.get('job_card_id')).toBe(card.id);
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(_queue().some((ev) => ev.name === 'checklist_to_entry')).toBe(true);
    nav.search = (link.getAttribute('href') ?? '').split('?')[1] ?? '';
    renderApp(
      <KnowledgeShell>
        <KnowledgeNewPage />
      </KnowledgeShell>,
    );
    await waitFor(() => {
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).toBe(PREP_SPACE_ID);
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(
        PREP_CATEGORY_ID,
      );
    });
    const drawerText = (screen.getByTestId('drawer-text') as HTMLTextAreaElement).value;
    expect(drawerText).not.toContain(String(card.id));
    expect(drawerText).not.toContain(itemId);
    const back = screen.getByTestId('prep-return');
    expect(back.textContent).toBe('面试准备');
    const backQuery = new URLSearchParams((back.getAttribute('href') ?? '').split('?')[1] ?? '');
    expect(back.getAttribute('href')?.startsWith('/prep/match?')).toBe(true);
    expect(backQuery.get('job_card_id')).toBe(card.id);
    expect(backQuery.get('checklist_item_id')).toBe(itemId);
  });

  it('AC-09-9 步骤 1 失败提示失败且不扣次，可以重新生成', async () => {
    const card = await create();
    await analyze(card.id!, 'step1_fail');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByText(t('prep.failed'))).toBeTruthy();
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(screen.getByTestId('generate').textContent).toContain('重新生成');
    expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('prep-stage').querySelector('[data-pose]')).toBeNull();
  });

  it('AC-09-10a 岗位解析次数用完后按钮置灰并提示额度用尽', async () => {
    mockPrep.setQuota({ used: 10, reserved: 0, limit: 10 });
    const card = mockPrep.seed({ title: '满额' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    await waitFor(() =>
      expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(true),
    );
    expect(screen.getByText(t('quota.exhausted', { 功能: '岗位解析' }))).toBeTruthy();
  });

  it('AC-09-22 高分 happy，证据不足则低置信度且没有 J7', async () => {
    const file = await upload();
    const high = await create({ title: '高分', resume_file_id: file.id });
    await analyze(high.id!);
    select(high.id!);
    const view = renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain('86/100');
    expect(screen.getByTestId('prep-stage').querySelector('[data-pose="happy"]')).toBeTruthy();
    expect(screen.getByText(t('prep.match_high'))).toBeTruthy();
    view.unmount();
    const low = await create({ title: '低分', resume_file_id: file.id });
    await analyze(low.id!, 'low_conf');
    select(low.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    const score = await screen.findByTestId('match-score');
    expect(score.textContent).toContain('42/100');
    expect(score.getAttribute('data-low')).toBe('true');
    expect(screen.getByText(t('prep.match_low_conf'))).toBeTruthy();
    expect(screen.queryByText(t('prep.match_high'))).toBeNull();
    expect(screen.getByTestId('prep-stage').querySelector('[data-pose]')).toBeNull();
  });

  it('AC-09-23 部分失败进度 0 且无小己，重试成功后进度 100', async () => {
    const card = await create();
    await analyze(card.id!, 'step2_fail');
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByText(t('prep.step_failed'))).toBeTruthy();
    expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('0');
    expect(screen.getByTestId('prep-stage').querySelector('img')).toBeNull();
    fireEvent.click(screen.getByTestId('retry-step'));
    await waitFor(
      () => expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
      {
        timeout: 8000,
      },
    );
  });

  it('AC-09-24 引导态和步骤失败无小己，编辑弹窗是 mini', async () => {
    const guide = await create({ title: '引导' });
    await analyze(guide.id!);
    const partial = await create({ title: '部分' });
    await analyze(partial.id!, 'step2_fail');
    select(guide.id!);
    const view = renderApp(<PrepApp view="match" pollMs={20} />);
    expect(await screen.findByText(t('prep.match_guide'))).toBeTruthy();
    expect(screen.getByTestId('prep-stage').querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '写自述' }));
    const dialog = await screen.findByTestId('card-dialog');
    expect(dialog.querySelector('[data-role="mini"]')).toBeTruthy();
    expect(dialog.querySelector('[data-pose]')).toBeNull();
    expect(dialog.querySelector('[data-copy-key="prep.cross_border"]')).toBeTruthy();
    view.unmount();
    select(partial.id!);
    renderApp(<PrepApp pollMs={20} />);
    expect(await screen.findByText(t('prep.step_failed'))).toBeTruthy();
    expect(screen.getByTestId('prep-stage').querySelector('img')).toBeNull();
  });

  it('AC-09-36 岗位卡达到上限后不能新建', async () => {
    mockPrep.setJobCardsMax(1);
    const card = mockPrep.seed({ title: '仅有' });
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    await waitFor(() =>
      expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(true),
    );
    expect(screen.getByText(t('prep.job_cards_full'))).toBeTruthy();
    await expect(create({ title: '再来一张' })).rejects.toMatchObject({ status: 409 });
    mockPrep.reset();
    mockPrep.seedCount(50);
    await expect(create({ title: '第五十一' })).rejects.toMatchObject({
      status: 409,
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('AC-09-39 确认删除后 toast、切到下一张，次数不退，无卡进空态', async () => {
    mockPrep.setJobCardsMax(2);
    const file = await upload();
    const older = await create({ title: '甲', resume_file_id: file.id });
    const newer = await create({ title: '乙', resume_file_id: file.id });
    await analyze(older.id!);
    select(newer.id!);
    renderApp(<PrepApp pollMs={20} />);
    await waitFor(() =>
      expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(true),
    );
    fireEvent.click(await screen.findByTestId(`menu-${newer.id}`));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByText(t('prep.delete_card_confirm'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect((await screen.findByRole('status')).textContent).toContain(t('prep.card_deleted'));
    await waitFor(() => expect(screen.queryByText('乙')).toBeNull());
    expect(
      screen
        .getAllByText('甲')
        .some((el) => el.closest('li')?.className.includes('bg-primary-soft')),
    ).toBe(true);
    expect(mockPrep.quota().used).toBe(1);
    expect(mockPrep.file(file.id!)?.resume_text_redacted).toBe(RESUME);
    await waitFor(() =>
      expect((screen.getByTestId('new-card') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId(`menu-${older.id}`));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByTestId('empty-cards')).toBeTruthy();
    expect(screen.getByText(t('prep.no_card'))).toBeTruthy();
  });

  it('AC-09-51 生成中按钮禁用并显示正在生成', async () => {
    const card = await create();
    await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: card.id! } });
    select(card.id!);
    renderApp(<PrepApp pollMs={5000} />);
    expect(await screen.findByText(/已进行 \d+ 分 \d+ 秒/)).toBeTruthy();
    expect(screen.getByTestId('stop-generate').textContent).toBe(t('common.stop'));
    expect(screen.queryByText(t('prep.task_in_progress'))).toBeNull();
    expect(document.body.textContent).not.toContain('大约需要 1 分钟');
    expect(screen.queryByTestId('generate')).toBeNull();
    expect(screen.queryByTestId('retry-step')).toBeNull();
  });

  it('AC-09-52 过期后点重试此步显示不能再重试', async () => {
    const bump = pinClock();
    const card = await create();
    await analyze(card.id!, 'step2_fail');
    const held = mockPrep.reservation(card.id!);
    bump(held!.expiresAt - Date.parse('2026-10-23T01:00:00Z') + 1000);
    select(card.id!);
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('retry-step'));
    expect((await screen.findByTestId('inline-error')).textContent).toContain(
      t('prep.retry_expired'),
    );
    expect(mockPrep.quota().reserved).toBe(0);
  });

  it('AC-09-53 确认重新生成；额度不够则 toast 且重试此步还在', async () => {
    const bump = pinClock();
    const card = await create({ title: '换轮' });
    await analyze(card.id!, 'step2_fail');
    const old = mockPrep.reservation(card.id!);
    select(card.id!);
    const view = renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    expect(await screen.findByText(t('prep.regenerate_confirm'))).toBeTruthy();
    expect(screen.getByRole('heading', { name: '重新生成这张卡？' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('regen-confirm'));
    await waitFor(() => expect(screen.queryByTestId('retry-step')).toBeNull());
    expect(mockPrep.history(card.id!).some((r) => r.releaseReason === 'user_regenerate')).toBe(
      true,
    );
    expect(mockPrep.reservation(card.id!)?.taskId).not.toBe(old?.taskId);
    view.unmount();

    bump(61_000);
    const back = await create({ title: '回滚' });
    await analyze(back.id!, 'step2_fail');
    mockPrep.setQuota({ used: 10, reserved: 1, limit: 10 });
    select(back.id!);
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    fireEvent.click(await screen.findByTestId('regen-confirm'));
    expect((await screen.findByRole('status')).textContent).toContain('岗位解析');
    expect(screen.getByTestId('inline-error').textContent).toContain(
      t('quota.exhausted', { 功能: '岗位解析' }),
    );
    expect(screen.getByTestId('retry-step')).toBeTruthy();
    expect(screen.getByText(t('prep.step_failed'))).toBeTruthy();
    expect(mockPrep.reservation(back.id!)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
    });
  });

  it('J26 简历上传关闭时隐藏字段，上传接口 403', async () => {
    mockPrep.setUploadEnabled(false);
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('new-card'));
    expect(await screen.findByText(t('prep.resume_upload_disabled'))).toBeTruthy();
    expect(screen.getByTestId('resume-field').querySelector('input[type="file"]')).toBeNull();
    const fd = new FormData();
    fd.set('purpose', 'resume');
    fd.set('file', new File(['hello'], 'a.txt', { type: 'text/plain' }));
    await expect(request('post', '/files', { body: fd })).rejects.toMatchObject({
      status: 403,
      code: 'RESUME_UPLOAD_DISABLED',
    });
  });

  it('刷新后若仍在生成则继续轮询直到完成', async () => {
    const card = mockPrep.seed({
      title: '轮询',
      phase: 'running',
      analyze_status: 'generating',
      step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    });
    select(card.id!);
    const spy = vi.spyOn(globalThis, 'fetch');
    const detailGets = () =>
      spy.mock.calls.filter((c) => String(c[0]).includes(`/job-cards/${card.id}`)).length;
    const first = renderApp(<PrepApp pollMs={1000} />);
    await waitFor(() => {
      expect(detailGets()).toBeGreaterThan(0);
      expect(screen.getByText(/已进行 \d+ 分 \d+ 秒/)).toBeTruthy();
    });
    expect(screen.queryByText(t('prep.failed'))).toBeNull();
    expect(document.body.textContent).not.toContain('大约需要 1 分钟');
    const mid = detailGets();
    expect(screen.queryByTestId('breakdown')).toBeNull();
    first.unmount();
    renderApp(<PrepApp pollMs={30} />);
    await waitFor(() => expect(screen.getByTestId('breakdown')).toBeTruthy(), { timeout: 8000 });
    expect(detailGets()).toBeGreaterThan(mid);
    await waitFor(() => expect(screen.getByTestId('generate').textContent).toContain('重新生成'), {
      timeout: 8000,
    });
    spy.mockRestore();
  });

  it('prep-03 押题开关关闭时路由重定向到岗位解析', async () => {
    mockPrep.setQuestionsEnabled(false);
    renderApp(<QuestionsPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/prep'));
    expect(screen.queryByTestId('questions-panel')).toBeNull();
  });

  it('prep-states 30 格，失败和引导态不放小己', () => {
    render(<PrepStateBoard />);
    const cells = screen.getAllByTestId('prep-cell');
    expect(cells).toHaveLength(30);
    expect(cells.map((c) => c.getAttribute('data-cell'))).toEqual([...PREP_CELL_IDS]);
    const img = (id: string) => document.querySelector(`[data-cell="${id}"] img`);
    for (const id of ['J1', 'J2', 'J5', 'J10', 'J12', 'J13', 'J14', 'J21', 'J23', 'J25', 'J26']) {
      expect(img(id)).toBeNull();
    }
    expect(img('S30')?.getAttribute('data-pose')).toBe('empty');
    expect(img('S30')?.getAttribute('src')).toBe(POSE_ASSET.empty);
    expect(img('J4')?.getAttribute('data-pose')).toBe('think');
    expect(img('J7')?.getAttribute('data-pose')).toBe('happy');
    expect(document.querySelector('[data-cell="J13"] img[src*="xj-mini"]')).toBeNull();
    expect(document.querySelector('[data-cell="J13"] img[alt="小己"]')).toBeNull();
    expect(screen.getByText(t('prep.q_generic'))).toBeTruthy();
  });
});
