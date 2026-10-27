/**
 * PPT 调用层（openapi：templates / projects / outline / generate）。
 * 不请求已废弃的 GET /ppt/projects/{projectId}/download。
 * 错误走 pptError：ctx=ppt 的对照表，页数越界用附录 F 的 ppt.pages_range。
 */
import { request } from '@/lib/api/client';
import type { components, operations } from '@/api/generated/schema';
import { ApiError, fillCopy, resolveError, type ResolvedError } from '@/lib/errors';

export type PptProject = components['schemas']['PptProject'];
export type PptTemplate = components['schemas']['PptTemplate'];
type CreateBody = operations['createPptProject']['requestBody']['content']['application/json'];
export type PptUpdate =
  operations['updatePptProject']['requestBody']['content']['application/json'];

export const listTemplates = () => request<PptTemplate[]>('get', '/ppt/templates');

export const createProject = (conversationId: CreateBody['conversation_id']) =>
  request<PptProject>('post', '/ppt/projects', { body: { conversation_id: conversationId } });

export const getProject = (projectId: string) =>
  request<PptProject>('get', '/ppt/projects/{projectId}', { params: { projectId } });

/** PATCH updatePptProject：大纲、范围、模板、回退步骤。 */
export const saveOutline = (projectId: string, body: PptUpdate) =>
  request<PptProject>('patch', '/ppt/projects/{projectId}', { params: { projectId }, body });

/** POST generatePptOutline（qa_daily）。502 → ppt.failed，429 → quota.exhausted。 */
export const generateOutline = (projectId: string) =>
  request<PptProject>('post', '/ppt/projects/{projectId}/outline', { params: { projectId } });

/** POST generatePpt（ppt_daily）。202 后轮询 getProject，时限 180s。 */
export const generate = (projectId: string) =>
  request<PptProject>('post', '/ppt/projects/{projectId}/generate', { params: { projectId } });

/**
 * 对照表没有 reason=pages_range 这一行，resolveError 会落到 common.error。
 * 附录 F 与后端 message 都是 ppt.pages_range，这里改选这个 key。
 */
export function pptError(e: unknown, vars: Record<string, string | number> = {}): ResolvedError {
  const resolved = resolveError(
    e instanceof ApiError
      ? e
      : { code: 'INTERNAL_ERROR', message: e instanceof Error ? e.message : String(e) },
    'ppt',
    vars,
  );
  if (
    e instanceof ApiError &&
    e.code === 'VALIDATION_ERROR' &&
    e.details.reason === 'pages_range'
  ) {
    return { ...resolved, key: 'ppt.pages_range', text: fillCopy('ppt.pages_range', vars) };
  }
  return resolved;
}
