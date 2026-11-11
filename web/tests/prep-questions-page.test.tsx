// @vitest-environment jsdom
/**
 * AC-09-15：feature_questions_enabled 打开时 prep-03 不离开，按六类显示题数；
 * 关闭时回到 /prep。条目命中保留 entry_ids，练习状态 PATCH 后刷新仍在。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import QuestionsPage from '@/app/prep/questions/page';
import { request } from '@/lib/api/client';
import { t } from '@/lib/i18n';
import { QUESTION_CATEGORIES, QUESTION_CATEGORY_LABEL } from '@/lib/prep/questions';
import type { PrepCard } from '@/lib/prep/types';
import { remember } from '@/components/prep/model';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import { renderWithProviders } from './components/render-with-providers';

const replace = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep/questions',
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const ENTRY_A = '00000000-0000-4000-8000-0000000000e1';
const ENTRY_B = '00000000-0000-4000-8000-0000000000e2';
const HIT = '00000000-0000-4000-8000-0000000000a2';

const COUNTS = {
  self_awareness: 1,
  project: 2,
  technical: 1,
  behavioral: 1,
  learning: 1,
  pressure: 1,
} as const;

function question(
  id: string,
  category: keyof typeof COUNTS,
  over: Partial<NonNullable<PrepCard['questions']>[number]> = {},
) {
  return {
    id,
    category,
    stem: `${category} 考察题 ${id.slice(-2)}`,
    skill: 'Hive',
    basis: 'jd' as const,
    entry_ids: [] as string[],
    points: ['先写口径再举例'],
    status: 'unpracticed' as const,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  replace.mockClear();
});

describe('prep-03 押题页', () => {
  it('AC-09-15 开关打开后 prep-03 不重定向并按六类显示题数，关闭时重定向，命中条目保留 entry_ids，PATCH 后刷新仍在', async () => {
    mockPrep.setQuestionsEnabled(false);
    renderWithProviders(<QuestionsPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/prep'));
    expect(screen.queryByTestId('questions-panel')).toBeNull();
    expect(screen.queryByTestId('question-group-project')).toBeNull();
    cleanup();
    replace.mockClear();

    mockPrep.setQuestionsEnabled(true);
    const card = mockPrep.seed({
      title: '虚构数仓岗',
      analyze_status: 'ready',
      questions_status: 'ready',
      generic_questions: false,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      questions: [
        question('00000000-0000-4000-8000-0000000000a1', 'self_awareness'),
        question(HIT, 'project', { basis: 'entry', entry_ids: [ENTRY_A, ENTRY_B] }),
        question('00000000-0000-4000-8000-0000000000a3', 'project'),
        question('00000000-0000-4000-8000-0000000000a4', 'technical'),
        question('00000000-0000-4000-8000-0000000000a5', 'behavioral'),
        question('00000000-0000-4000-8000-0000000000a6', 'learning'),
        question('00000000-0000-4000-8000-0000000000a7', 'pressure'),
      ],
    });
    remember(card.id!);
    renderWithProviders(<QuestionsPage />);
    expect(await screen.findByRole('heading', { name: '面试押题' })).toBeTruthy();
    expect(await screen.findByTestId('questions-panel')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByTestId('step-2').tagName).toBe('A');
    expect(screen.getByTestId('step-2').getAttribute('href')).toBe('/prep/questions');
    expect(screen.queryByTestId('step-3')).toBeNull();
    expect(screen.getByTestId('steps-locked').textContent).toBe(t('prep.steps_locked'));
    expect(document.body.textContent).not.toContain('二期');

    const groups = QUESTION_CATEGORIES.map((category) =>
      screen.getByTestId(`question-group-${category}`),
    );
    expect(groups.map((node) => node.getAttribute('data-testid'))).toEqual(
      QUESTION_CATEGORIES.map((category) => `question-group-${category}`),
    );
    let total = 0;
    for (const category of QUESTION_CATEGORIES) {
      const count = COUNTS[category];
      total += count;
      const group = screen.getByTestId(`question-group-${category}`);
      expect(group.getAttribute('data-count')).toBe(String(count));
      expect(screen.getByTestId(`question-count-${category}`).textContent).toBe(String(count));
    }
    expect(total).toBe(7);
    expect(screen.queryByTestId(`entry-ids-${HIT}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`expand-${HIT}`));
    const hits = screen.getByTestId(`entry-ids-${HIT}`);
    expect(hits.querySelector(`[data-entry-id="${ENTRY_A}"]`)).toBeTruthy();
    expect(hits.querySelector(`[data-entry-id="${ENTRY_B}"]`)).toBeTruthy();
    expect(screen.getByTestId(`practice-${HIT}`)).toHaveProperty('value', 'unpracticed');

    fireEvent.change(screen.getByTestId(`practice-${HIT}`), { target: { value: 'mastered' } });
    await waitFor(() =>
      expect(screen.getByTestId(`practice-${HIT}`)).toHaveProperty('value', 'mastered'),
    );
    const stored = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    const kept = stored.questions?.find((item) => item.id === HIT);
    expect(kept?.status).toBe('mastered');
    expect(kept?.entry_ids).toEqual([ENTRY_A, ENTRY_B]);
    expect(kept?.basis).toBe('entry');

    cleanup();
    renderWithProviders(<QuestionsPage />);
    expect(await screen.findByTestId(`practice-${HIT}`)).toHaveProperty('value', 'mastered');
    fireEvent.click(screen.getByTestId(`expand-${HIT}`));
    const again = screen.getByTestId(`entry-ids-${HIT}`);
    expect(again.querySelector(`[data-entry-id="${ENTRY_A}"]`)).toBeTruthy();
    expect(again.querySelector(`[data-entry-id="${ENTRY_B}"]`)).toBeTruthy();
    expect(screen.getByTestId('question-count-project').textContent).toBe('2');
  });

  it('AC-09-15 展开后看见考察点，收起后看不见', async () => {
    const id = '00000000-0000-4000-8000-0000000000b1';
    openQuestions([question(id, 'project', { points: ['先核对指标口径'] })]);
    expect(await screen.findByTestId('questions-panel')).toBeTruthy();
    expect(screen.queryByText('先核对指标口径')).toBeNull();
    const toggle = screen.getByTestId(`expand-${id}`);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByTestId(`focus-${id}`).textContent).toContain('考察点');
    expect(screen.getByText('先核对指标口径')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('先核对指标口径')).toBeNull();
  });

  it('AC-09-15 六类分组题数合计在 10 到 20，类名按 PRD', async () => {
    const questions = QUESTION_CATEGORIES.flatMap((category, index) => [
      question(`00000000-0000-4000-8000-0000000001${index}1`, category),
      question(`00000000-0000-4000-8000-0000000001${index}2`, category),
    ]);
    openQuestions(questions);
    expect(await screen.findByTestId('questions-panel')).toBeTruthy();
    let total = 0;
    for (const category of QUESTION_CATEGORIES) {
      const count = Number(screen.getByTestId(`question-count-${category}`).textContent);
      expect(count).toBe(2);
      expect(
        screen.getByRole('heading', { name: new RegExp(QUESTION_CATEGORY_LABEL[category]) }),
      ).toBeTruthy();
      total += count;
    }
    expect(total).toBeGreaterThanOrEqual(10);
    expect(total).toBeLessThanOrEqual(20);
  });

  it('AC-09-10b questions_daily 已用 5 次再生成按钮置灰（S36）并提示 quota.exhausted，点击不发请求', async () => {
    stubQuestionsQuota(0);
    const spy = vi.spyOn(globalThis, 'fetch');
    openQuestions([question('00000000-0000-4000-8000-0000000000c1', 'technical')]);
    const button = await screen.findByTestId('questions-generate');
    await waitFor(() => expect(button.getAttribute('data-cell')).toBe('S36'));
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-copy-key="quota.exhausted"]')?.textContent).toBe(
      t('quota.exhausted', { 功能: '押题' }),
    );
    const before = questionPosts(spy).length;
    fireEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(questionPosts(spy).length).toBe(before);
  });

  it('AC-09-10b 仍有押题次数时再生成可点并 POST /questions', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    openQuestions([question('00000000-0000-4000-8000-0000000000c2', 'learning')]);
    const button = await screen.findByTestId('questions-generate');
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(button.getAttribute('data-cell')).toBeNull();
    expect(screen.queryByTestId('questions-generate')?.textContent).toContain('重新生成');
    fireEvent.click(button);
    await waitFor(() => expect(questionPosts(spy).length).toBeGreaterThan(0));
  });

  it('AC-09-15 展开后同时看见考察点和回答要点', async () => {
    const id = '00000000-0000-4000-8000-0000000000d1';
    openQuestions([
      question(id, 'technical', {
        skill: 'Hive',
        points: ['先写口径再举例'],
        basis: 'entry',
        entry_ids: [ENTRY_A],
      }),
    ]);
    expect(await screen.findByTestId('questions-panel')).toBeTruthy();
    expect(screen.queryByText('回答要点')).toBeNull();
    expect(screen.queryByText('先写口径再举例')).toBeNull();
    expect(screen.queryByTestId(`skill-focus-${id}`)).toBeNull();

    fireEvent.click(screen.getByTestId(`expand-${id}`));
    const skillBlock = screen.getByTestId(`skill-focus-${id}`);
    const pointsBlock = screen.getByTestId(`points-focus-${id}`);
    expect(skillBlock.textContent).toContain('考察点');
    expect(skillBlock.textContent).toContain('Hive');
    expect(skillBlock.textContent).not.toContain('先写口径再举例');
    expect(pointsBlock.textContent).toContain('回答要点');
    expect(pointsBlock.textContent).toContain('先写口径再举例');
    expect(pointsBlock.textContent).not.toContain('考察点');
    expect(
      screen.getByTestId(`entry-ids-${id}`).querySelector(`[data-entry-id="${ENTRY_A}"]`),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId(`expand-${id}`));
    expect(screen.getByTestId(`expand-${id}`).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('回答要点')).toBeNull();
    expect(screen.queryByText('先写口径再举例')).toBeNull();
    expect(screen.queryByTestId(`skill-focus-${id}`)).toBeNull();
    expect(screen.queryByTestId(`entry-ids-${id}`)).toBeNull();
  });
});

function openQuestions(questions: PrepCard['questions'], over: Partial<PrepCard> = {}) {
  mockPrep.setQuestionsEnabled(true);
  const card = mockPrep.seed({
    title: '虚构数仓岗',
    analyze_status: 'ready',
    questions_status: 'ready',
    generic_questions: false,
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    questions,
    ...over,
  });
  remember(card.id!);
  renderWithProviders(<QuestionsPage />);
  return card;
}

function stubQuestionsQuota(remaining: number) {
  server.use(
    http.get('*/api/v1/quota', () =>
      HttpResponse.json({
        date: '2026-10-28',
        reset_at: '2026-10-28T16:00:00Z',
        items: [
          { key: 'jobprep_daily', used: 0, reserved: 0, limit: 10, remaining: 10, warn80: false },
          {
            key: 'questions_daily',
            used: 5 - remaining,
            reserved: 0,
            limit: 5,
            remaining,
            warn80: false,
          },
          { key: 'qa_daily', used: 0, reserved: 0, limit: 50, remaining: 50, warn80: false },
          { key: 'organize_daily', used: 0, reserved: 0, limit: 30, remaining: 30, warn80: false },
          { key: 'ppt_daily', used: 0, reserved: 0, limit: 3, remaining: 3, warn80: false },
          { key: 'export_daily', used: 0, reserved: 0, limit: 5, remaining: 5, warn80: false },
        ],
      }),
    ),
  );
}

function callUrl(input: unknown) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  return String(input);
}

function questionPosts(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((call) => {
    const url = callUrl(call[0]);
    const init = call[1] as RequestInit | undefined;
    const method = (
      init?.method ?? (call[0] instanceof Request ? call[0].method : 'GET')
    ).toUpperCase();
    return method === 'POST' && /\/questions(?:\?|$)/.test(url);
  });
}
