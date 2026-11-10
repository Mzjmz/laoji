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

/**
 * 最近一条若仍在 running，先恢复进行中。
 * 否则有未确认成功就走对比（T86-03b，失败不能盖住它）。
 * 都没有才恢复失败。
 */
export function pickRecoverable(items: UnconfirmedOrganize[]): UnconfirmedOrganize | null {
  const ordered = [...items].sort((a, b) =>
    a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0,
  );
  const newest = ordered[0];
  if (!newest) return null;
  if (newest.status === 'running') return newest;
  return (
    ordered.find((item) => !item.status || item.status === 'succeeded') ??
    ordered.find((item) => item.status === 'failed') ??
    null
  );
}
