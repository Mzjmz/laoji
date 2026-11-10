'use client';
/** 把 GET /organize 的一条未确认任务收成抽屉里的整理会话。正文以服务端为准。 */
import type { OrganizeBody, OrganizeResult, UnconfirmedOrganize } from '@/lib/knowledge/api';
import type { OrganizeSession } from './composer';

export function pendingToSession(row: UnconfirmedOrganize): OrganizeSession {
  const source = (row.source ?? {}) as OrganizeBody['source'];
  const text =
    source && typeof source === 'object' && 'text' in source && typeof source.text === 'string'
      ? source.text
      : row.original_text;
  const result: OrganizeResult = {
    task_id: row.task_id,
    original_text: row.original_text,
    items: row.items,
    duplicates: row.duplicates,
    ...(row.hint ? { hint: row.hint } : {}),
  };
  return {
    result,
    body: { source, allow_split: row.allow_split },
    spaceId: row.space_id ?? '',
    categoryId: row.category_id,
    text,
  };
}
