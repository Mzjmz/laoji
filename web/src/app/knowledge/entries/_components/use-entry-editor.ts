'use client';
/**
 * P05 编辑状态：自动保存只写 localStorage（10s 防抖，不调 PATCH、不加 version，AC-05-4）；
 * 显式保存带 version（乐观锁）；冲突 S41 保留草稿 +「刷新」；离开有改动弹 S10。
 */
import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { ApiError } from '@/lib/errors';
import { isVersionConflict, updateEntry, type Entry } from '@/lib/knowledge/api';
import {
  AUTOSAVE_MS,
  bindDraftOwner,
  clearDraft,
  draftKey,
  isDirty,
  loadDraft,
  saveDraft,
  shouldOfferRestore,
  type Draft,
  type DraftFields,
} from '@/lib/knowledge/draft';
import { kqk, useEntry, useMe } from '@/lib/knowledge/queries';

export const pickFields = (e: Entry): DraftFields => ({
  title: e.title ?? '',
  question: e.question ?? '',
  key_points: e.key_points ?? [],
  content_md: e.content_md ?? '',
  tags: e.tags ?? [],
  difficulty: e.difficulty ?? null,
  category_id: e.category_id,
});

export const entryPath = (id: string) => `/knowledge/entries/${id}`;

export function useEntryEditor(entryId: string) {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const entry = useEntry(entryId);
  const userId = me.data?.id;
  const key = userId ? draftKey(userId, { entryId }) : null;

  const [base, setBase] = useState<{ fields: DraftFields; version: number } | null>(null);
  const [fields, setFields] = useState<DraftFields | null>(null);
  const [restore, setRestore] = useState<Draft | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  /** 草稿版本比服务端旧：恢复前确认覆盖（裁定） */
  const [staleConfirm, setStaleConfirm] = useState<{ draft: Draft; serverVersion: number } | null>(
    null,
  );

  useEffect(() => {
    if (userId) bindDraftOwner(userId);
  }, [userId]);

  const adopt = useCallback(
    (e: Entry) => {
      const f = pickFields(e);
      setBase({ fields: f, version: e.version ?? 1 });
      setFields(f);
      const d = key ? loadDraft(key) : null;
      setRestore(shouldOfferRestore(d, f) ? d : null);
    },
    [key],
  );

  useEffect(() => {
    if (entry.data && key && !base) adopt(entry.data);
  }, [entry.data, key, base, adopt]);

  const dirty = !!fields && !!base && isDirty(fields, base.fields);

  // 自动保存：只写本地
  useEffect(() => {
    if (!dirty || !key || !fields || !base) return;
    const t = setTimeout(
      () => setSavedAt(saveDraft(key, fields, base.version).savedAt),
      AUTOSAVE_MS,
    );
    return () => clearTimeout(t);
  }, [dirty, key, fields, base]);

  // 关闭标签页 / 刷新：浏览器原生确认
  useEffect(() => {
    if (!dirty) return;
    const h = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const titleOk = !!fields?.title?.trim();
  const update = (patch: Partial<DraftFields>) => setFields((f) => (f ? { ...f, ...patch } : f));

  const save = async (override?: DraftFields) => {
    const fields_ = override ?? fields;
    if (!fields_?.title?.trim() || !base || saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await updateEntry(entryId, base.version, {
        ...fields_,
        title: fields_.title!.trim(),
      });
      if (key) clearDraft(key);
      qc.setQueryData(kqk.entry(entryId), r);
      void qc.invalidateQueries({ queryKey: ['entries'] });
      setBase({ fields: pickFields(r), version: r.version ?? base.version + 1 });
      router.push(entryPath(entryId));
    } catch (e) {
      if (isVersionConflict(e)) {
        if (key) setSavedAt(saveDraft(key, fields_, base.version).savedAt);
        setConflict(true);
      } else setError(e instanceof ApiError ? e : null);
    } finally {
      setSaving(false);
    }
  };

  /** S41「刷新」：取服务端最新版本，草稿保留并提示恢复 */
  const refresh = async () => {
    const r = await entry.refetch();
    if (!r.data) return;
    setConflict(false);
    adopt(r.data);
  };

  const restoreDraft = () => {
    if (!restore || !base) return;
    if (restore.baseVersion !== null && restore.baseVersion < base.version) {
      setStaleConfirm({ draft: restore, serverVersion: base.version });
      return;
    }
    setFields({ ...restore.fields });
    setRestore(null);
  };
  /** 确认覆盖：用草稿内容 + 服务端当前 version 保存 */
  const confirmStale = () => {
    if (!staleConfirm) return;
    const f = { ...staleConfirm.draft.fields };
    setStaleConfirm(null);
    setRestore(null);
    setFields(f);
    void save(f);
  };
  /** 取消：草稿保留在本地，不提交 */
  const cancelStale = () => setStaleConfirm(null);
  const discardDraft = () => {
    if (key) clearDraft(key);
    setRestore(null);
  };

  const requestLeave = (href: string) => (dirty ? setLeaveTo(href) : router.push(href));
  const confirmLeave = () => {
    if (key && fields && base) saveDraft(key, fields, base.version);
    const to = leaveTo;
    setLeaveTo(null);
    if (to) router.push(to);
  };

  return {
    entry,
    fields,
    update,
    dirty,
    titleOk,
    saving,
    save,
    savedAt,
    conflict,
    refresh,
    error,
    restore,
    restoreDraft,
    discardDraft,
    leaveTo,
    requestLeave,
    confirmLeave,
    cancelLeave: () => setLeaveTo(null),
    staleConfirm,
    confirmStale,
    cancelStale,
  };
}
