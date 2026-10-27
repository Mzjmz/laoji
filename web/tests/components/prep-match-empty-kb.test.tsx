// @vitest-environment jsdom
/**
 * AC-09-4 匹配页：有简历、知识库 0 条。
 * 只覆盖匹配 UI。押题（P1，TASK-P1-22）不在这里测。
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
import { mockKnowledge } from '@/mocks/fe-b-knowledge';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
/** 无简历且 kbHit 时 mock 会引用的条目。有简历、知识库为空时不得出现。 */
const PHANTOM_ENTRY = '00000000-0000-4000-8000-0000000000e1';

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

async function listEntryIds() {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const body = await request<{ items?: { id?: string }[]; next_cursor?: string | null }>(
      'get',
      '/entries',
      { query: cursor ? { cursor, limit: 20 } : { limit: 20 } },
    );
    for (const item of body.items ?? []) if (item.id) ids.push(item.id);
    if (!body.next_cursor) break;
    cursor = body.next_cursor;
  }
  return ids;
}

/** 删光知识库条目。种子库默认有 1 条，这里要保证是 0。 */
async function emptyKb() {
  for (const id of await listEntryIds()) {
    await request('delete', '/entries/{entryId}', { params: { entryId: id } });
  }
  expect(await listEntryIds()).toEqual([]);
  expect(mockKnowledge.state.entries.filter((e) => !e.deleted)).toEqual([]);
  for (const space of mockKnowledge.state.spaces) expect(space.entry_count ?? 0).toBe(0);
}

async function create(resumeFileId: string) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, resume_file_id: resumeFileId },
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

async function analyze(id: string) {
  await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: id } });
  return poll(id);
}

function assertResumeMatch(card: PrepCard, where: string) {
  expect(card.has_resume, where).toBe(true);
  expect(card.analyze_status, where).toBe('ready');
  expect(card.step_status?.match, where).toBe('ok');
  expect(card.match_basis, where).toBe('resume');
  expect(card.match?.basis, where).toBe('resume');
  expect(card.match?.confidence, where).toBe('normal');
  const score = card.match?.score;
  expect(typeof score, where).toBe('number');
  expect(Number.isInteger(score), where).toBe(true);
  expect(score, where).toBeGreaterThanOrEqual(0);
  expect(score, where).toBeLessThanOrEqual(100);
  const skills = card.match?.skills ?? [];
  expect(skills.length, where).toBeGreaterThan(0);
  for (const skill of skills) {
    const evidence = skill.evidence ?? [];
    expect(evidence.length, `${where} ${skill.name}`).toBeGreaterThan(0);
    for (const ev of evidence) {
      expect(ev.type, `${where} ${skill.name}`).toBe('resume');
      expect(ev.ref_id, `${where} ${skill.name}`).toBe(card.resume_file_id);
      expect((ev.quote ?? '').length, `${where} ${skill.name}`).toBeGreaterThan(0);
    }
  }
  const raw = JSON.stringify(card.match);
  expect(raw, where).not.toContain(PHANTOM_ENTRY);
  expect(raw, where).not.toContain('"entry"');
  expect(raw, where).not.toContain('"self"');
}

async function expectMatchScreen(score: number) {
  const panel = await screen.findByTestId('match-panel');
  expect(panel.textContent).toContain('主要依据 JD + 简历');
  const scoreEl = screen.getByTestId('match-score');
  expect(scoreEl.textContent).toContain(`${score}/100`);
  expect(scoreEl.getAttribute('data-low')).toBe('false');
  expect(screen.queryByText(t('prep.match_guide'))).toBeNull();
  expect(screen.queryByText(t('prep.match_no_resume'))).toBeNull();
  expect(screen.queryByText(t('prep.no_evidence'))).toBeNull();
  expect(document.querySelector('[data-copy-key="prep.no_evidence"]')).toBeNull();
  const skills = screen.getByTestId('skills');
  expect(skills.textContent).toContain('简历');
  expect(skills.textContent).not.toContain('条目');
  expect(skills.textContent).not.toContain('自述');
  expect(skills.textContent).not.toContain(t('prep.no_evidence'));
  const hrefs = [...panel.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
  expect(hrefs.some((href) => href.includes('/knowledge/entries/'))).toBe(false);
  expect(panel.textContent).not.toContain(PHANTOM_ENTRY);
  expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
}

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-4 有简历且知识库为空的匹配', () => {
  it('AC-09-4 有简历且知识库 0 条时匹配正常出分，证据只有简历，无条目引用，不误报 prep.no_evidence', async () => {
    await emptyKb();
    const file = mockPrep.seedFile({ filename: 'cv.txt', text: RESUME });
    const created = await create(file.id!);
    expect(created.has_resume).toBe(true);
    const card = await analyze(created.id!);
    assertResumeMatch(card, '首次生成');
    expect(card.match?.score).toBe(86);
    expect(mockPrep.quota().used).toBe(1);
    sessionStorage.setItem('laoji.prep.card', card.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    await expectMatchScreen(86);
    expect(await listEntryIds()).toEqual([]);
  });

  it('AC-09-4 知识库仍为 0 条且命中标记为真时，有简历仍按简历出分，重新生成不拦截、不引用条目', async () => {
    await emptyKb();
    mockPrep.setKbHit(true);
    const file = mockPrep.seedFile({ filename: 'cv.txt', text: RESUME });
    const created = await create(file.id!);
    const first = await analyze(created.id!);
    assertResumeMatch(first, 'kbHit 仍走简历');
    expect(first.match?.basis).not.toBe('kb');
    expect(first.match?.score).not.toBe(64);
    sessionStorage.setItem('laoji.prep.card', first.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);
    await expectMatchScreen(first.match!.score!);
    fireEvent.click(screen.getByTestId('generate'));
    await waitFor(
      () => {
        expect(mockPrep.quota().used).toBe(2);
        expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
      },
      { timeout: 8000 },
    );
    const again = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: first.id! },
    });
    assertResumeMatch(again, '重新生成');
    expect(again.match?.score).toBe(first.match?.score);
    await expectMatchScreen(again.match!.score!);
    expect(await listEntryIds()).toEqual([]);
    expect(screen.queryByText(t('prep.too_fast'))).toBeNull();
    expect(screen.queryByText(t('prep.failed'))).toBeNull();
  });
});
