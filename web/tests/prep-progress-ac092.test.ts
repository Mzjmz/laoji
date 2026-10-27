import { describe, expect, it } from 'vitest';
import { prepProgress } from '@/lib/prep/progress';
import type { components } from '@/api/generated/schema';

/**
 * AC-09-2。对照 prep-progress.test.ts，只补 PRD §1.2 还没断言的格子。
 * ① 完成 = analyze_status ready，且 breakdown / match / plan 都是 ok。
 * ② 未开放：① 完成 = 100，灰态押题不进分母。
 * ② 开放：① 完成 = 50，押题 ready 才是 100。
 * partial、failed、skipped、pending、running 都不算完成。
 */

type Card = {
  analyze_status?: components['schemas']['AnalyzeStatus'] | null;
  step_status?: components['schemas']['StepStatus'] | null;
  questions_status?: components['schemas']['JobStepStatus'] | null;
};

const step1Done: Card = {
  analyze_status: 'ready',
  step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
};

const rows: Array<{
  name: string;
  questionsOpen: boolean;
  card: Card | null | undefined;
  expected: 0 | 50 | 100;
}> = [
  {
    name: '②未开放且①完成，灰态押题 failed 不进分母，进度 100',
    questionsOpen: false,
    card: { ...step1Done, questions_status: 'failed' },
    expected: 100,
  },
  {
    name: '②未开放且①完成，灰态押题 ready 仍是 100',
    questionsOpen: false,
    card: { ...step1Done, questions_status: 'ready' },
    expected: 100,
  },
  {
    name: '②未开放，步骤 3 failed 的 partial 不算①完成',
    questionsOpen: false,
    card: {
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
    },
    expected: 0,
  },
  {
    name: '②未开放，步骤 3 skipped 的 partial 不算①完成',
    questionsOpen: false,
    card: {
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'skipped' },
    },
    expected: 0,
  },
  {
    name: '②未开放，步骤 1 failed 且后续仍 pending，进度 0',
    questionsOpen: false,
    card: {
      analyze_status: 'failed',
      step_status: { breakdown: 'failed', match: 'pending', plan: 'pending' },
    },
    expected: 0,
  },
  {
    name: '②未开放，匹配 running 不算①完成',
    questionsOpen: false,
    card: {
      analyze_status: 'generating',
      step_status: { breakdown: 'ok', match: 'running', plan: 'pending' },
    },
    expected: 0,
  },
  {
    name: '②未开放，尚未开始（none / pending）进度 0',
    questionsOpen: false,
    card: {
      analyze_status: 'none',
      step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    },
    expected: 0,
  },
  {
    name: '②开放且①完成、押题 failed：50，failed 不算②完成',
    questionsOpen: true,
    card: { ...step1Done, questions_status: 'failed' },
    expected: 50,
  },
  {
    name: '②开放且① failed、押题 ready：0，失败的①不算完成',
    questionsOpen: true,
    card: {
      analyze_status: 'failed',
      step_status: { breakdown: 'failed', match: 'skipped', plan: 'skipped' },
      questions_status: 'ready',
    },
    expected: 0,
  },
  {
    name: '无岗位卡（undefined）进度 0',
    questionsOpen: true,
    card: undefined,
    expected: 0,
  },
];

describe('AC-09-2 进度 §1.2 缺口', () => {
  it.each(rows)('AC-09-2 $name', ({ card, questionsOpen, expected }) => {
    expect(prepProgress(card, questionsOpen)).toBe(expected);
  });
});
