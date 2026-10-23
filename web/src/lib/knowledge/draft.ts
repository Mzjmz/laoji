/**
 * P05 自动保存：只写 localStorage（裁定），不调 PATCH。显式「保存」才走 updateEntry(version)。
 * 版本冲突时本地草稿保留（entry.version_conflict），刷新后可恢复。
 */
import type { EntryInput } from './api';

export const AUTOSAVE_MS = 10_000;
const PREFIX = 'laoji:draft:';
const OWNER_KEY = 'laoji:draft-owner';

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

/** laoji:draft:<userId>:entry:<id>（裁定）；新建条目 id 用 new:<spaceId> */
export const draftKey = (userId: string, target: { entryId: string } | { newInSpace: string }) =>
  `${PREFIX}${userId}:entry:${'entryId' in target ? target.entryId : `new:${target.newInSpace}`}`;

const store = () => (typeof window === 'undefined' ? null : window.localStorage);

/** 清掉某个用户的全部草稿 */
export function clearUserDrafts(userId: string) {
  const s = store();
  if (!s) return;
  const pre = `${PREFIX}${userId}:`;
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k?.startsWith(pre)) keys.push(k);
  }
  keys.forEach((k) => s.removeItem(k));
}

/** 登录态拿到 userId 时调用：换了账号就清掉上一个用户的草稿 */
export function bindDraftOwner(userId: string) {
  const s = store();
  if (!s) return;
  const prev = s.getItem(OWNER_KEY);
  if (prev && prev !== userId) clearUserDrafts(prev);
  s.setItem(OWNER_KEY, userId);
}

/** 退出登录：清掉当前用户的全部草稿 */
export function clearOwnerDrafts() {
  const s = store();
  const owner = s?.getItem(OWNER_KEY);
  if (!s || !owner) return;
  clearUserDrafts(owner);
  s.removeItem(OWNER_KEY);
}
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
