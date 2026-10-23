import { describe, expect, it } from 'vitest';
import { jdLengthIssue, prepProgress } from '@/lib/prep/progress';

const done = {
  analyze_status: 'ready' as const,
  step_status: { breakdown: 'ok' as const, match: 'ok' as const, plan: 'ok' as const },
};

describe('进度 0/100 计算', () => {
  it('② 未开放时 partial、生成中、失败为 0，① 完成 100', () => {
    expect(
      prepProgress(
        {
          analyze_status: 'partial',
          step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
        },
        false,
      ),
    ).toBe(0);
    expect(
      prepProgress(
        {
          analyze_status: 'generating',
          step_status: { breakdown: 'running', match: 'pending', plan: 'pending' },
        },
        false,
      ),
    ).toBe(0);
    expect(
      prepProgress(
        {
          analyze_status: 'failed',
          step_status: { breakdown: 'failed', match: 'skipped', plan: 'skipped' },
        },
        false,
      ),
    ).toBe(0);
    expect(prepProgress(done, false)).toBe(100);
    expect(prepProgress(null, false)).toBe(0);
  });

  it('② 开放后 ① 完成是 50，押题 ready 才是 100', () => {
    expect(prepProgress({ ...done, questions_status: 'none' }, true)).toBe(50);
    expect(prepProgress({ ...done, questions_status: 'generating' }, true)).toBe(50);
    expect(prepProgress({ ...done, questions_status: 'ready' }, true)).toBe(100);
    expect(
      prepProgress(
        {
          analyze_status: 'partial',
          step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
          questions_status: 'ready',
        },
        true,
      ),
    ).toBe(0);
  });

  it('JD 49 字过短，50 与 20000 可过，20001 过长', () => {
    expect(jdLengthIssue('岗'.repeat(49))).toBe('short');
    expect(jdLengthIssue('岗'.repeat(50))).toBeNull();
    expect(jdLengthIssue('岗'.repeat(20000))).toBeNull();
    expect(jdLengthIssue('岗'.repeat(20001))).toBe('long');
  });
});
