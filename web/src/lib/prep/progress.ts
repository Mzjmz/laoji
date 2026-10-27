import type { components } from '@/api/generated/schema';
import { codePointLength } from '@/lib/code-point-length';

type JobCard = components['schemas']['JobCard'];

/** JD / 自述长度（PRD F09）。JD 按码点计，表单和 mock 共用这个判断。 */
export const JD_MIN = 50;
export const JD_MAX = 20_000;
export const SELF_MAX = 500;

export function jdLengthIssue(text: string): 'short' | 'long' | null {
  const n = codePointLength(text);
  if (n < JD_MIN) return 'short';
  if (n > JD_MAX) return 'long';
  return null;
}

type ProgressCard = {
  analyze_status?: JobCard['analyze_status'] | null;
  step_status?: JobCard['step_status'] | null;
  questions_status?: JobCard['questions_status'] | null;
};

/**
 * §1.2：进度 = 已完成的已开放步骤 / 已开放步骤。
 * ② 未开放时，① 完成（三子步 ok 且 analyze_status=ready）= 100%；partial / 生成中 / 失败 = 0%。
 * ② 开放后 ① 完成 = 50%，押题 ready = 100%。灰态步骤不进分母。
 */
export function prepProgress(
  card: ProgressCard | null | undefined,
  questionsOpen: boolean,
): 0 | 50 | 100 {
  const s = card?.step_status;
  const stepsDone =
    card?.analyze_status === 'ready' &&
    s?.breakdown === 'ok' &&
    s?.match === 'ok' &&
    s?.plan === 'ok';
  if (!stepsDone) return 0;
  if (!questionsOpen) return 100;
  return card?.questions_status === 'ready' ? 100 : 50;
}
