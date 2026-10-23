/**
 * P05 自动保存：只写 localStorage（裁定），不调 PATCH。显式「保存」才走 updateEntry(version)。
 * 版本冲突时本地草稿保留（entry.version_conflict），刷新后可恢复。
 */
import type { EntryInput } from './api';

export const AUTOSAVE_MS = 10_000;
const PREFIX = 'laoji:draft:entry:';

export type DraftFields = Pick<
  EntryInput,
  'title' | 'question' | 'key_points' | 'content_md' | 'tags' | 'difficulty' | 'category_id'
>;
export interface Draft {
  fields: DraftFields;
  /** 起稿时服务端版本；新建条目为 null */
  baseVersion: number | null;
  savedAt: number;
}

/** 已有条目用 entryId；新建条目用 new:<spaceId> */
export const draftKey = (target: { entryId: string } | { newInSpace: string }) =>
  PREFIX + ('entryId' in target ? target.entryId : `new:${target.newInSpace}`);

const store = () => (typeof window === 'undefined' ? null : window.localStorage);

export function saveDraft(
  key: string,
  fields: DraftFields,
  baseVersion: number | null,
  now = Date.now(),
) {
  const d: Draft = { fields, baseVersion, savedAt: now };
  try {
    store()?.setItem(key, JSON.stringify(d));
  } catch {
    // 配额满 / 隐私模式：自动保存失败不打断编辑
  }
  return d;
}

export function loadDraft(key: string): Draft | null {
  try {
    const raw = store()?.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    return d && typeof d.savedAt === 'number' && d.fields ? d : null;
  } catch {
    return null;
  }
}

export const clearDraft = (key: string) => store()?.removeItem(key);

const norm = (f: DraftFields) =>
  JSON.stringify({
    title: f.title ?? '',
    question: f.question ?? '',
    key_points: f.key_points ?? [],
    content_md: f.content_md ?? '',
    tags: f.tags ?? [],
    difficulty: f.difficulty ?? null,
    category_id: f.category_id ?? null,
  });
export const isDirty = (a: DraftFields, b: DraftFields) => norm(a) !== norm(b);

/** 打开 P05 编辑时：有草稿且与服务端内容不同 → 提示恢复 */
export const shouldOfferRestore = (draft: Draft | null, server: DraftFields) =>
  !!draft && isDirty(draft.fields, server);
