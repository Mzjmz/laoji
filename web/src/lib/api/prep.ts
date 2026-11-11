/**
 * 岗位卡调用层（openapi /job-cards*）。
 * 生产只走 request → /api/v1。MSW 留在测试里，本文件不引用 mocks。
 */
import type { components, operations } from '@/api/generated/schema';
import { ApiError, resolveError, type ResolvedError } from '@/lib/errors';
import { request } from './client';

type Call = { signal?: AbortSignal; headers?: Record<string, string> };

export type JobCard = components['schemas']['JobCard'];
export type JobCardInput = components['schemas']['JobCardInput'];
export type JobCardSummary = components['schemas']['JobCardSummary'];
export type ChecklistItem = components['schemas']['ChecklistItem'];
export type JobCardList =
  operations['listJobCards']['responses'][200]['content']['application/json'];
export type QuestionStatus = 'unpracticed' | 'viewed' | 'mastered';

const idOf = (jobCardId: string) => ({ jobCardId });

/** GET /job-cards。条目是 JobCardSummary，按更新时间倒序。 */
export const listJobCards = (query?: { cursor?: string; limit?: number }) =>
  request<JobCardList>('get', '/job-cards', { query });

/** GET /job-cards/{jobCardId}。生成中由页面轮询。 */
export const getJobCard = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('get', '/job-cards/{jobCardId}', { params: idOf(jobCardId), ...opts });

/** POST /job-cards。不计次。JD 短于 50 个码点 → 400，对照表 prep.jd_too_short。 */
export const createJobCard = (body: JobCardInput, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards', { body, ...opts });

/** PATCH /job-cards/{jobCardId}。不计次。 */
export const updateJobCard = (jobCardId: string, body: JobCardInput, opts: Call = {}) =>
  request<JobCard>('patch', '/job-cards/{jobCardId}', {
    params: idOf(jobCardId),
    body,
    ...opts,
  });

/** DELETE /job-cards/{jobCardId}。204。 */
export const deleteJobCard = (jobCardId: string, opts: Call = {}) =>
  request<void>('delete', '/job-cards/{jobCardId}', { params: idOf(jobCardId), ...opts });

/** POST /job-cards/{jobCardId}/breakdown。202，之后轮询 GET。 */
export const generateAnalysis = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards/{jobCardId}/breakdown', {
    params: idOf(jobCardId),
    ...opts,
  });

/** POST /job-cards/{jobCardId}/match。202。 */
export const generateMatch = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards/{jobCardId}/match', { params: idOf(jobCardId), ...opts });

/** POST /job-cards/{jobCardId}/retry。只重跑失败步，不另占 jobprep_daily。 */
export const retryStep = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards/{jobCardId}/retry', { params: idOf(jobCardId), ...opts });

/** POST /job-cards/{jobCardId}/cancel。202 返回当前卡片；没有可取消的任务是 409。 */
export const cancelJobCard = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards/{jobCardId}/cancel', { params: idOf(jobCardId), ...opts });

/** POST /job-cards/{jobCardId}/questions。202。 */
export const generateQuestions = (jobCardId: string, opts: Call = {}) =>
  request<JobCard>('post', '/job-cards/{jobCardId}/questions', {
    params: idOf(jobCardId),
    ...opts,
  });

/** PATCH /job-cards/{jobCardId}/questions/{questionId}。204，不计次。 */
export const patchQuestion = (
  jobCardId: string,
  questionId: string,
  status: QuestionStatus,
  opts: Call = {},
) =>
  request<void>('patch', '/job-cards/{jobCardId}/questions/{questionId}', {
    params: { jobCardId, questionId },
    body: { status },
    ...opts,
  });

/** PATCH /job-cards/{jobCardId}/checklist。200，不计次。 */
export const patchChecklist = (jobCardId: string, items: ChecklistItem[], opts: Call = {}) =>
  request<JobCard>('patch', '/job-cards/{jobCardId}/checklist', {
    params: idOf(jobCardId),
    body: { items },
    ...opts,
  });

/** 岗位卡错误走 ctx=prep 的对照表。 */
export function prepError(e: unknown, vars: Record<string, string | number> = {}): ResolvedError {
  return resolveError(
    e instanceof ApiError
      ? e
      : { code: 'INTERNAL_ERROR', message: e instanceof Error ? e.message : String(e) },
    'prep',
    vars,
  );
}
