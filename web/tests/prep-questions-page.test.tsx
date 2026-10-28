// @vitest-environment jsdom
/**
 * AC-09-15：feature_questions_enabled 打开时 prep-03 不离开，按六类显示题数；
 * 关闭时回到 /prep。条目命中保留 entry_ids，练习状态 PATCH 后刷新仍在。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import QuestionsPage from '@/app/prep/questions/page';
import { request } from '@/lib/api/client';
import { QUESTION_CATEGORIES } from '@/lib/prep/questions';
import type { PrepCard } from '@/lib/prep/types';
import { remember } from '@/components/prep/model';
import { mockPrep } from '@/mocks/fe-a-prep';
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
    expect(screen.getByTestId('step-3').tagName).toBe('SPAN');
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
    const again = screen.getByTestId(`entry-ids-${HIT}`);
    expect(again.querySelector(`[data-entry-id="${ENTRY_A}"]`)).toBeTruthy();
    expect(again.querySelector(`[data-entry-id="${ENTRY_B}"]`)).toBeTruthy();
    expect(screen.getByTestId('question-count-project').textContent).toBe('2');
  });
});
