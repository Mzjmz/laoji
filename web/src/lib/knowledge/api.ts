/**
 * FE-3 调用层：spaces / categories / entries / files / organize / search（openapi 2.3.0）。
 * 错误统一由 FE-A client 抛 ApiError；quota 直接用 FE-A 的 useQuota，不在这里重复封装。
 */
import { request } from '@/lib/api/client';
import type { components, operations } from '@/api/generated/schema';
import { ApiError } from '@/lib/errors';

type S = components['schemas'];
type BodyOf<O extends keyof operations> = operations[O] extends {
  requestBody?: { content: { 'application/json': infer B } };
}
  ? B
  : never;
type JsonOf<O extends keyof operations, C extends number> =
  operations[O]['responses'] extends Record<C, { content: { 'application/json': infer T } }>
    ? T
    : never;

export type Space = S['Space'];
export type SpaceInput = S['SpaceInput'];
export type Category = S['Category'];
export type Entry = S['Entry'];
export type EntryInput = S['EntryInput'];
export type UploadFile = S['UploadFile'];
export type OrganizeResult = S['OrganizeResult'];
export type Difficulty = S['Difficulty'];
export type EntryList = JsonOf<'listEntries', 200>;
export type EntryQuery = NonNullable<operations['listEntries']['parameters']['query']>;
export type SearchBody = BodyOf<'search'>;
export type SearchResult = JsonOf<'search', 200>;
export type SearchHit = SearchResult['items'][number];
export type OrganizeBody = BodyOf<'createOrganizeTask'>;
export type ConfirmBody = BodyOf<'confirmOrganize'>;
export type UnconfirmedOrganizeList = JsonOf<'listUnconfirmedOrganize', 200>;
export type UnconfirmedOrganize = UnconfirmedOrganizeList['items'][number];
export type DeleteCategoryBody = NonNullable<BodyOf<'deleteCategory'>>;

// ---- spaces ----
export const listSpaces = () => request<Space[]>('get', '/spaces');
/** openapi 不改（裁定）：调用方显式传 type */
export const createSpace = (body: SpaceInput) =>
  request<Space>('post', '/spaces', { body: { ...body, name: body.name.trim() } });
/** 只提交名称。系统空间再带 type / description / icon 会被服务端拒绝。 */
export const updateSpace = (spaceId: string, body: { name: string }) =>
  request<Space>('patch', '/spaces/{spaceId}', {
    params: { spaceId },
    body: { name: body.name.trim() },
  });
/** 删除需回传空间名确认；系统空间 403 */
export const deleteSpace = (spaceId: string, confirmName: string) =>
  request<void>('delete', '/spaces/{spaceId}', {
    params: { spaceId },
    body: { confirm_name: confirmName },
  });

// ---- categories ----
export const listCategories = (spaceId: string) =>
  request<Category[]>('get', '/spaces/{spaceId}/categories', { params: { spaceId } });
export const createCategory = (spaceId: string, name: string) =>
  request<Category>('post', '/spaces/{spaceId}/categories', {
    params: { spaceId },
    body: { name: name.trim() },
  });
export const reorderCategories = (spaceId: string, categoryIds: string[]) =>
  request<void>('put', '/spaces/{spaceId}/categories/order', {
    params: { spaceId },
    body: { category_ids: categoryIds },
  });
export const renameCategory = (categoryId: string, name: string) =>
  request<Category>('patch', '/categories/{categoryId}', {
    params: { categoryId },
    body: { name: name.trim() },
  });
export const deleteCategory = (categoryId: string, body?: DeleteCategoryBody) =>
  request<void>('delete', '/categories/{categoryId}', { params: { categoryId }, body });

// ---- entries ----
/** 列表项不含 content_md，摘要用 excerpt（裁定 A7） */
export const listEntries = (query: EntryQuery = {}) =>
  request<EntryList>('get', '/entries', { query });
export const getEntry = (entryId: string) =>
  request<Entry>('get', '/entries/{entryId}', { params: { entryId } });
export const createEntry = (body: EntryInput) => request<Entry>('post', '/entries', { body });
/** 乐观锁：必须带上次读到的 version；冲突抛 STATE_CONFLICT（details.reason=version_conflict） */
export const updateEntry = (entryId: string, version: number, patch: EntryInput) =>
  request<Entry>('patch', '/entries/{entryId}', {
    params: { entryId },
    body: { ...patch, version },
  });
export const deleteEntry = (entryId: string) =>
  request<void>('delete', '/entries/{entryId}', { params: { entryId } });

/** 错误详情口径以后端实现为准（架构师裁定） */
export interface ConflictDetails {
  reason?: string;
  current_version?: number;
  /** reason=mode_required 时：分类下条目数，弹窗展示 */
  entry_count?: number;
}
export interface LimitDetails {
  /** 单数：space / category / entry */
  resource?: 'space' | 'category' | 'entry' | (string & {});
  limit?: number;
}
const conflict = (e: unknown) =>
  e instanceof ApiError && e.code === 'STATE_CONFLICT'
    ? ((e.details ?? {}) as ConflictDetails)
    : null;
export const isVersionConflict = (e: unknown) => conflict(e)?.reason === 'version_conflict';
/** 版本冲突时服务端当前版本 */
export const currentVersionOf = (e: unknown) => conflict(e)?.current_version;
/** 删非空分类未带 mode → 弹窗选 move / delete_all */
export const isModeRequired = (e: unknown) => conflict(e)?.reason === 'mode_required';
/** mode_required 时的条目数 */
export const modeRequiredCountOf = (e: unknown) =>
  isModeRequired(e) ? conflict(e)?.entry_count : undefined;
/** LIMIT_EXCEEDED：读 details.resource（space / category / entry）与 limit，不读 key */
export const limitOf = (e: unknown) =>
  e instanceof ApiError && e.code === 'LIMIT_EXCEEDED' ? ((e.details ?? {}) as LimitDetails) : null;

// ---- files ----
export const UPLOAD_MAX = 10 * 1024 * 1024;
export const UPLOAD_EXT = ['md', 'txt', 'pdf'] as const;
export const fileExt = (name: string) => (name.split('.').pop() ?? '').toLowerCase();
/** 本地预检（服务端仍会校验）：返回文案 key + 变量，null 表示通过 */
export function precheckFile(f: { name: string; size: number }) {
  const ext = fileExt(f.name);
  if (!(UPLOAD_EXT as readonly string[]).includes(ext))
    return { key: 'upload.bad_type', vars: { ext } } as const;
  if (f.size > UPLOAD_MAX) return { key: 'upload.too_large' } as const;
  return null;
}
export const uploadFile = (file: File, purpose: 'entry' | 'reading' = 'entry') => {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('purpose', purpose);
  return request<UploadFile>('post', '/files', { body: fd });
};
export const deleteFile = (fileId: string) =>
  request<void>('delete', '/files/{fileId}', { params: { fileId } });

// ---- organize（同步；轮询切换见 organize.ts） ----
export const postOrganize = (body: OrganizeBody, signal?: AbortSignal) =>
  request<OrganizeResult>('post', '/organize', { body, signal });
/** 本人尚未确认的整理结果。关页后 /knowledge/new 用它恢复抽屉。 */
export const listUnconfirmedOrganize = () => request<UnconfirmedOrganizeList>('get', '/organize');
export const confirmOrganize = (taskId: string, body: ConfirmBody) =>
  request<Entry[]>('post', '/organize/{taskId}/confirm', { params: { taskId }, body });
/** 失败整理标成已处理。不创建条目。 */
export const abandonOrganize = (taskId: string) =>
  request<Entry[]>('post', '/organize/{taskId}/confirm', {
    params: { taskId },
    body: { abandon: true },
  });

// ---- search（不计限额） ----
export const search = (body: SearchBody, signal?: AbortSignal) =>
  request<SearchResult>('post', '/search', { body: { ...body, query: body.query.trim() }, signal });
