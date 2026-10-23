// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import {
  currentVersionOf,
  fileExt,
  isModeRequired,
  isVersionConflict,
  limitOf,
  modeRequiredCountOf,
  precheckFile,
  UPLOAD_MAX,
} from '@/lib/knowledge/api';
import {
  AUTOSAVE_MS,
  bindDraftOwner,
  clearDraft,
  clearOwnerDrafts,
  draftKey,
  isDirty,
  loadDraft,
  saveDraft,
  shouldOfferRestore,
} from '@/lib/knowledge/draft';
import { duplicatesByIndex, runOrganize, type OrganizeTransport } from '@/lib/knowledge/organize';
import { ApiError } from '@/lib/errors';
import { toExcerpt } from '@/mocks/fe-b-knowledge';

describe('FE-3 文件预检', () => {
  it('只收 md/txt/pdf，≤10MB', () => {
    expect(precheckFile({ name: 'a.MD', size: 1 })).toBeNull();
    expect(precheckFile({ name: 'a.pdf', size: UPLOAD_MAX })).toBeNull();
    expect(precheckFile({ name: 'a.pdf', size: UPLOAD_MAX + 1 })).toEqual({
      key: 'upload.too_large',
    });
    expect(precheckFile({ name: 'a.docx', size: 1 })).toEqual({
      key: 'upload.bad_type',
      vars: { ext: 'docx' },
    });
    expect(fileExt('noext')).toBe('noext');
  });
});

describe('FE-3 版本冲突识别', () => {
  it('只认 STATE_CONFLICT + reason=version_conflict', () => {
    const mk = (code: string, details?: Record<string, unknown>) =>
      new ApiError(409, { code, message: 'x', details } as ConstructorParameters<
        typeof ApiError
      >[1]);
    expect(isVersionConflict(mk('STATE_CONFLICT', { reason: 'version_conflict' }))).toBe(true);
    expect(isVersionConflict(mk('STATE_CONFLICT', { reason: 'mode_required' }))).toBe(false);
    expect(isModeRequired(mk('STATE_CONFLICT', { reason: 'mode_required' }))).toBe(true);
    expect(
      modeRequiredCountOf(mk('STATE_CONFLICT', { reason: 'mode_required', entry_count: 3 })),
    ).toBe(3);
    expect(
      currentVersionOf(mk('STATE_CONFLICT', { reason: 'version_conflict', current_version: 7 })),
    ).toBe(7);
    expect(limitOf(mk('LIMIT_EXCEEDED', { resource: 'space', limit: 20 }))).toEqual({
      resource: 'space',
      limit: 20,
    });
    expect(limitOf(mk('STATE_CONFLICT'))).toBeNull();
    expect(isVersionConflict(new Error('x'))).toBe(false);
  });
});

describe('FE-3 自动保存草稿（只写 localStorage）', () => {
  beforeEach(() => localStorage.clear());
  it('key 区分已有条目和新建', () => {
    expect(draftKey('u1', { entryId: 'e1' })).toBe('laoji:draft:u1:entry:e1');
    expect(draftKey('u1', { newInSpace: 's1' })).toBe('laoji:draft:u1:entry:new:s1');
  });
  it('存取清除；坏数据返回 null', () => {
    const k = draftKey('u1', { entryId: 'e1' });
    saveDraft(k, { title: 't', content_md: 'c' }, 3, 1000);
    expect(loadDraft(k)).toEqual({
      fields: { title: 't', content_md: 'c' },
      baseVersion: 3,
      savedAt: 1000,
    });
    clearDraft(k);
    expect(loadDraft(k)).toBeNull();
    localStorage.setItem(k, '{bad');
    expect(loadDraft(k)).toBeNull();
  });
  it('换账号清掉上一个用户的草稿，退出登录清掉当前用户草稿', () => {
    bindDraftOwner('u1');
    saveDraft(draftKey('u1', { entryId: 'a' }), { title: 'a' }, 1);
    saveDraft(draftKey('u1', { newInSpace: 's' }), { title: 'b' }, null);
    localStorage.setItem('other', 'keep');
    bindDraftOwner('u1');
    expect(loadDraft(draftKey('u1', { entryId: 'a' }))).not.toBeNull();
    bindDraftOwner('u2');
    expect(loadDraft(draftKey('u1', { entryId: 'a' }))).toBeNull();
    expect(loadDraft(draftKey('u1', { newInSpace: 's' }))).toBeNull();
    saveDraft(draftKey('u2', { entryId: 'a' }), { title: 'c' }, 1);
    clearOwnerDrafts();
    expect(loadDraft(draftKey('u2', { entryId: 'a' }))).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
  });
  it('dirty 判断忽略 undefined 与空值差异；有差异才提示恢复', () => {
    expect(isDirty({ title: 'a' }, { title: 'a', tags: [], content_md: '' })).toBe(false);
    expect(isDirty({ title: 'a' }, { title: 'b' })).toBe(true);
    expect(shouldOfferRestore(null, { title: 'a' })).toBe(false);
    expect(
      shouldOfferRestore({ fields: { title: 'b' }, baseVersion: 1, savedAt: 0 }, { title: 'a' }),
    ).toBe(true);
    expect(AUTOSAVE_MS).toBe(10_000);
  });
});

describe('FE-3 整理请求层', () => {
  it('默认 allow_split=true，可替换 transport（为 202+轮询预留）', async () => {
    const seen: unknown[] = [];
    const fake: OrganizeTransport = async (b) => {
      seen.push(b);
      return { task_id: 't', items: [] };
    };
    await runOrganize({ source: { text: 'x' } }, { transport: fake });
    await runOrganize({ source: { text: 'x' }, allow_split: false }, { transport: fake });
    expect(seen).toEqual([
      { allow_split: true, source: { text: 'x' } },
      { allow_split: false, source: { text: 'x' } },
    ]);
  });
  it('duplicates 按 item_index 分组', () => {
    const m = duplicatesByIndex({
      duplicates: [
        { item_index: 0, entry_id: 'a', title: 'A' },
        { item_index: 0, entry_id: 'b', title: 'B' },
        { item_index: 2, entry_id: 'c', title: 'C' },
        { entry_id: 'd' },
      ],
    });
    expect(m.get(0)?.map((d) => d.entry_id)).toEqual(['a', 'b']);
    expect(m.get(2)).toHaveLength(1);
    expect(m.size).toBe(2);
  });
  it('mock excerpt 去 Markdown、≤120 字', () => {
    expect(toExcerpt('## 标题\n**粗** `code`')).toBe('标题 粗 code');
    expect(toExcerpt('字'.repeat(200))).toHaveLength(120);
  });
});
