// @vitest-environment jsdom
/**
 * T54-07：展开与标记把 category、status 一起放进 props。缺的一侧省略。题干、考察点、要点不进。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { QuestionsView } from '@/components/prep/QuestionsView';
import type { PrepCard } from '@/lib/prep/types';
import { _queue, _resetTrack } from '@/lib/track';
import { mockPrep } from '@/mocks/fe-a-prep';
import { renderWithProviders } from './render-with-providers';

const WITH_STATUS = '00000000-0000-4000-8000-0000000000a1';
const NO_STATUS = '00000000-0000-4000-8000-0000000000a2';
const STEM = '分区字段为什么不能进埋点';
const SKILL = '考察点Hive虚构标记';
const POINT = '回答要点虚构标记不得出现';

beforeEach(() => {
  _resetTrack();
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

function seed(): PrepCard {
  return mockPrep.seed({
    questions_status: 'ready',
    questions: [
      {
        id: WITH_STATUS,
        category: 'technical',
        stem: STEM,
        skill: SKILL,
        basis: 'jd',
        points: [POINT],
        status: 'viewed',
      },
      {
        id: NO_STATUS,
        category: 'project',
        stem: STEM,
        skill: SKILL,
        basis: 'jd',
        points: [POINT],
      },
    ],
  });
}

function names(eventName: string) {
  return _queue().filter((event) => event.name === eventName);
}

function assertNoBody(props: Record<string, unknown>) {
  const text = JSON.stringify(props);
  expect(text).not.toContain(STEM);
  expect(text).not.toContain(SKILL);
  expect(text).not.toContain(POINT);
  expect(Object.keys(props).every((key) => key === 'category' || key === 'status')).toBe(true);
}

describe('question_expand / question_mark', () => {
  it('展开带已有的 category 和 status，收起不再报，props 没有题干', () => {
    renderWithProviders(<QuestionsView card={seed()} />);
    fireEvent.click(screen.getByTestId(`expand-${WITH_STATUS}`));
    const opened = names('question_expand');
    expect(opened).toHaveLength(1);
    expect(opened[0]?.props).toEqual({ category: 'technical', status: 'viewed' });
    assertNoBody(opened[0]?.props ?? {});

    fireEvent.click(screen.getByTestId(`expand-${WITH_STATUS}`));
    expect(names('question_expand')).toHaveLength(1);
  });

  it('没有 status 字段时展开只报 category', () => {
    renderWithProviders(<QuestionsView card={seed()} />);
    fireEvent.click(screen.getByTestId(`expand-${NO_STATUS}`));
    const opened = names('question_expand');
    expect(opened).toHaveLength(1);
    expect(opened[0]?.props).toEqual({ category: 'project' });
    expect(opened[0]?.props).not.toHaveProperty('status');
    assertNoBody(opened[0]?.props ?? {});
  });

  it('标记成功后同时报 category 和 status，props 没有题干', async () => {
    renderWithProviders(<QuestionsView card={seed()} />);
    fireEvent.change(screen.getByTestId(`practice-${WITH_STATUS}`), {
      target: { value: 'mastered' },
    });
    await waitFor(() => expect(names('question_mark')).toHaveLength(1));
    const marked = names('question_mark')[0];
    expect(marked?.props).toEqual({ category: 'technical', status: 'mastered' });
    assertNoBody(marked?.props ?? {});
  });

  it('标记请求失败时不报 question_mark', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const card = seed();
    renderWithProviders(
      <QuestionsView card={{ ...card, id: '00000000-0000-4000-8000-0000000000ff' }} />,
    );
    fireEvent.change(screen.getByTestId(`practice-${WITH_STATUS}`), {
      target: { value: 'mastered' },
    });
    await waitFor(() => {
      const patched = spy.mock.calls.some((call) => String(call[0]).includes('/questions/'));
      expect(patched).toBe(true);
    });
    expect(names('question_mark')).toEqual([]);
  });
});
