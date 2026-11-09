// @vitest-environment jsdom
/**
 * 岗位准备主流程：建卡（含简历）→ 生成 → 三步按序成功 → 匹配分与证据 → 清单勾选。
 * 押题生成不在本文件。开关关闭时入口不可达。
 * 列表不带 jd_text（PRD v2.7.8），详情才带。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import QuestionsPage from '@/app/prep/questions/page';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { makeQueryClient } from '@/lib/api/hooks';
import { getJobCard, listJobCards } from '@/lib/api/prep';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
const QUOTE = '维度表不再拆分';
const STEPS = ['breakdown', 'match', 'plan'] as const;
type StepSnap = Record<(typeof STEPS)[number], string>;

const nav = vi.hoisted(() => ({ search: '' }));
const routerReplace = vi.hoisted(() => vi.fn());
const snaps: StepSnap[] = [];
const urls: string[] = [];
let restoreFetch: (() => void) | null = null;

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: routerReplace, push: () => {}, refresh: () => {} }),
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
      registerErrorSink({ toast: (text, key) => toast(text, key), toLogin: () => {} });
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

function watchRequest({ request: req }: { request: Request }) {
  urls.push(`${req.method} ${req.url}`);
}

function installFetchLog() {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await prev(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.split('?')[0] ?? '';
    if (/\/job-cards\/[0-9a-f-]{36}$/.test(path)) {
      try {
        const body = (await res.clone().json()) as { step_status?: StepSnap };
        if (body.step_status?.breakdown) snaps.push(body.step_status);
      } catch {
        /* 非 JSON */
      }
    }
    return res;
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = prev;
  };
}

function assertStepOrder() {
  const became: string[] = [];
  for (const step of snaps) {
    if (step.match === 'running' || step.match === 'ok') expect(step.breakdown).toBe('ok');
    if (step.plan === 'running' || step.plan === 'ok') {
      expect(step.breakdown).toBe('ok');
      expect(step.match).toBe('ok');
    }
    expect(step.match).not.toBe('skipped');
    expect(step.plan).not.toBe('skipped');
    for (const key of STEPS) {
      if (step[key] === 'ok' && !became.includes(key)) became.push(key);
    }
  }
  expect(became).toEqual([...STEPS]);
}

function expectQuestionsClosed() {
  const step = screen.getByTestId('step-2');
  expect(step.tagName).toBe('SPAN');
  expect(step.getAttribute('aria-disabled')).toBe('true');
  expect(step.getAttribute('data-coming-soon')).toBe('true');
  expect(step.closest('a, button')).toBeNull();
  expect(step.textContent).toContain(t('prep.coming_soon'));
  const hrefs = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).not.toContain('/prep/questions');
}

async function openCreate() {
  fireEvent.click(await screen.findByTestId('empty-new'));
  return screen.findByTestId('card-dialog');
}

async function uploadResume() {
  const input = screen.getByTestId('resume-field').querySelector('input[type="file"]');
  expect(input).toBeTruthy();
  // node:buffer 的 File 才能过 undici formData。jsdom File 会被收成空 blob，上传失败。
  // 解析后的文件跨 realm，mock 记成 upload.txt，页面仍显示已去除个人信息。
  const file = new NodeFile([RESUME], 'cv.txt', { type: 'text/plain' });
  fireEvent.change(input!, { target: { files: [file] } });
  await waitFor(() =>
    expect(screen.getByTestId('card-dialog').textContent).toContain('已去除个人信息'),
  );
}

function fillTitleAndJd(jd: string) {
  fireEvent.change(screen.getByLabelText('岗位名'), { target: { value: '数据开发' } });
  fireEvent.change(screen.getByLabelText('公司'), { target: { value: '示例公司' } });
  fireEvent.change(screen.getByLabelText('JD'), { target: { value: jd } });
}

async function saveCard() {
  fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const listed = await listJobCards();
  const id = listed.items?.[0]?.id ?? '';
  expect(id).not.toBe('');
  return id;
}

async function citeOwnEntry() {
  const list = await request<{ items?: { id?: string }[] }>('get', '/entries');
  const id = list.items?.find((row) => row.id)?.id ?? '';
  expect(id).not.toBe('');
  const full = await request<{ content_md?: string }>('get', '/entries/{entryId}', {
    params: { entryId: id },
  });
  expect(full.content_md ?? '').toContain(QUOTE);
  mockPrep.setCiteEntry({ id, quote: QUOTE });
  return id;
}

beforeEach(() => {
  sessionStorage.clear();
  nav.search = '';
  snaps.length = 0;
  urls.length = 0;
  mockPrep.setQuestionsEnabled(false);
  installFetchLog();
  server.events.on('request:start', watchRequest);
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  server.events.removeListener('request:start', watchRequest);
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('岗位准备三步主流程', () => {
  it('AC-09-1 新建含简历的岗位卡：49 个码点拦截 prep.jd_too_short，列表不返回 jd_text，详情才返回', async () => {
    renderApp(<PrepApp pollMs={20} />);
    await openCreate();
    fillTitleAndJd('岗'.repeat(49));
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    expect(await screen.findByText(t('prep.jd_too_short'))).toBeTruthy();
    expect(mockPrep.cardIds()).toHaveLength(0);

    await uploadResume();
    fillTitleAndJd(JD);
    const id = await saveCard();
    await waitFor(() => expect(screen.getByTestId('card-list').textContent).toContain('有简历'));
    const listed = await listJobCards();
    expect(listed.items?.some((row) => row.id === id)).toBe(true);
    for (const row of listed.items ?? []) {
      expect(row).not.toHaveProperty('jd_text');
      expect(JSON.stringify(row)).not.toContain(JD.slice(0, 12));
    }
    expect(screen.getByTestId('card-list').textContent ?? '').not.toContain(JD.slice(0, 12));
    const detail = await getJobCard(id);
    expect(detail.jd_text).toBe(JD);
    expect(detail.has_resume).toBe(true);
    expect(detail.resume_file_id).toBeTruthy();
  });

  it('AC-09-2 AC-09-40 生成后三步按序 ok，进度 100，只计 1 次 jobprep，报告含 ai.disclaimer', async () => {
    renderApp(<PrepApp pollMs={20} />);
    await openCreate();
    await uploadResume();
    fillTitleAndJd(JD);
    await saveCard();
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });

    fireEvent.click(await screen.findByTestId('generate'));
    await waitFor(() => expect(screen.getByTestId('breakdown')).toBeTruthy(), { timeout: 8000 });
    await waitFor(
      () => expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
      { timeout: 8000 },
    );
    assertStepOrder();
    expect(screen.getByTestId('breakdown').textContent).toContain('离线数仓');
    expect(screen.getAllByText(/硬实力/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/软实力/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('career-paths').querySelectorAll('li')).toHaveLength(3);
    const notes = document.querySelectorAll('[data-copy-key="ai.disclaimer"]');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toBe(t('ai.disclaimer'));
    expect(mockPrep.quota()).toEqual({ used: 1, reserved: 0, limit: 10 });
    expect(mockPrep.events().filter((ev) => ev.name === 'jd_analyze_done')).toHaveLength(1);
    expect(mockPrep.events().filter((ev) => ev.name === 'skill_match_done')).toHaveLength(1);
    expect(mockPrep.events().some((ev) => ev.name === 'questions_generate')).toBe(false);
    expectQuestionsClosed();
    const before = urls.filter((url) => url.includes('/questions')).length;
    fireEvent.click(screen.getByTestId('step-2'));
    expect(urls.filter((url) => url.includes('/questions')).length).toBe(before);
    const cfg = await request<{ feature_questions_enabled?: boolean }>('get', '/config/public');
    expect(cfg.feature_questions_enabled).toBe(false);
  });

  it('AC-09-3 AC-09-8 匹配 x/100，证据指向本人条目，清单勾选经 PATCH 保持，押题入口不可达', async () => {
    const ownId = await citeOwnEntry();
    renderApp(<PrepApp pollMs={20} />);
    await openCreate();
    await uploadResume();
    fillTitleAndJd(JD);
    const id = await saveCard();
    fireEvent.click(await screen.findByTestId('generate'));
    await waitFor(
      () => expect(screen.getByTestId('progress').getAttribute('data-progress')).toBe('100'),
      { timeout: 8000 },
    );
    cleanup();
    renderApp(<PrepApp view="match" pollMs={20} />);

    const card = await getJobCard(id);
    const score = card.match?.score;
    expect(Number.isInteger(score)).toBe(true);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
    expect((await screen.findByTestId('match-score')).textContent).toContain(`${score}/100`);
    const skills = card.match?.skills ?? [];
    expect(skills.length).toBeGreaterThan(0);
    const evidence = skills.flatMap((skill) => skill.evidence ?? []);
    for (const skill of skills) expect(['mastered', 'partial', 'gap']).toContain(skill.level);
    for (const ev of evidence) {
      if (ev.type === 'resume') {
        expect(ev.ref_id).toBe(card.resume_file_id);
        expect(RESUME).toContain(ev.quote ?? '');
      }
      if (ev.type === 'entry') expect(ev.ref_id).toBe(ownId);
      expect((ev.quote ?? '').length).toBeGreaterThan(0);
    }
    expect(evidence.filter((ev) => ev.type === 'entry')).toEqual([
      expect.objectContaining({ ref_id: ownId, quote: QUOTE }),
    ]);
    const panel = screen.getByTestId('skills');
    expect(panel.textContent).toContain('简历');
    expect(panel.textContent).toContain('条目');
    expect(panel.textContent).toContain('已掌握');
    expect(panel.textContent).toContain('部分');

    const box = screen.getAllByTestId(/^check-/)[0]!;
    const itemId = box.getAttribute('data-testid')?.replace('check-', '') ?? '';
    fireEvent.click(box);
    await waitFor(() =>
      expect((screen.getByTestId(`check-${itemId}`) as HTMLInputElement).checked).toBe(true),
    );
    expect(urls.some((url) => url.includes('/checklist') && url.startsWith('PATCH'))).toBe(true);
    cleanup();
    renderApp(<PrepApp view="match" pollMs={20} />);
    expect(((await screen.findByTestId(`check-${itemId}`)) as HTMLInputElement).checked).toBe(true);
    expect((screen.getAllByTestId(/^check-/)[1] as HTMLInputElement).checked).toBe(false);

    const link = screen.getByTestId(`to-note-${itemId}`);
    const noteQuery = new URLSearchParams((link.getAttribute('href') ?? '').split('?')[1] ?? '');
    expect(noteQuery.get('space_id')).toBeNull();
    expect(noteQuery.get('category_id')).toBeNull();
    expect(noteQuery.get('target_category_id')).toBe(PREP_CATEGORY_ID);
    expect(noteQuery.get('checklist_item_id')).toBe(itemId);
    expect(noteQuery.get('job_card_id')).toBe(id);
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
    expect(drawerText).not.toContain(id);
    expect(drawerText).not.toContain(itemId);

    const notes = document.querySelectorAll('[data-copy-key="ai.disclaimer"]');
    expect([...notes].some((node) => node.textContent === t('ai.disclaimer'))).toBe(true);
    expectQuestionsClosed();
    // 开关关闭：prep-03 回到 /prep（AC-09-15 修复后由页面内 replace 完成）。
    cleanup();
    routerReplace.mockClear();
    renderApp(<QuestionsPage />);
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/prep'));
  });
});
