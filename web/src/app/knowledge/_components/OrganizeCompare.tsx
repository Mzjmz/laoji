'use client';
/** P06 AI 对比：左原文，右 N 条可勾选卡片（可改标题），疑似重复提示（duplicates，只提示不合并），已选 n/N，确认入库。 */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { confirmOrganize, type EntryInput } from '@/lib/knowledge/api';
import { duplicatesByIndex } from '@/lib/knowledge/organize';
import { narrowPage, touchTarget } from '@/lib/responsive';
import { OrganizeBeads } from './OrganizeActivity';
import { useComposer } from './composer';
import { useOrganize } from './use-organize';

export function OrganizeCompare() {
  const c = useComposer();
  const s = c.session!;
  const qc = useQueryClient();
  const toast = useToast();
  const org = useOrganize();
  const [items, setItems] = useState<EntryInput[]>(() => s.result.items ?? []);
  const [checked, setChecked] = useState<boolean[]>(() => (s.result.items ?? []).map(() => true));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<ApiError | 'other' | null>(null);
  const dups = useMemo(() => duplicatesByIndex(s.result), [s.result]);
  const n = checked.filter(Boolean).length;
  const missingCategory = items.some((it, i) => checked[i] && !(s.categoryId ?? it.category_id));

  const reorganize = async () => {
    const r = await org.run(s.body);
    if (!r) return;
    c.setSession({ ...s, result: r });
    setItems(r.items ?? []);
    setChecked((r.items ?? []).map(() => true));
  };

  const confirm = async () => {
    if (!n || saving || missingCategory) return;
    setSaving(true);
    setErr(null);
    try {
      const picked = items
        .filter((_, i) => checked[i])
        .map((it) => ({
          ...it,
          ...(s.spaceId ? { space_id: s.spaceId } : {}),
          category_id: s.categoryId ?? it.category_id,
        }));
      const saved = await confirmOrganize(s.result.task_id!, { items: picked });
      toast(`已入库 ${saved.length} 条`);
      void qc.invalidateQueries({ queryKey: ['entries'] });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      c.setSession(null);
    } catch (e) {
      // 断网 / TypeError 不是 ApiError。对比页、勾选和标题留着，红字用 common.error。
      setErr(e instanceof ApiError ? e : 'other');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section data-page="P06-compare" className={`flex flex-col gap-4 ${narrowPage}`}>
      {s.result.hint && <p className="text-xs text-fg-2">{s.result.hint}</p>}
      <div data-testid="organize-columns" className="flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          <h2 className="mb-2 text-xs text-fg-3">原文</h2>
          <div
            data-testid="original"
            className="whitespace-pre-wrap break-words rounded-card bg-card p-4 text-sm text-ink shadow-card"
          >
            {s.result.original_text}
          </div>
        </div>
        <ul className="flex min-w-0 flex-1 flex-col gap-2" data-testid="organize-items">
          {items.map((it, i) => (
            <li
              key={i}
              data-testid="organize-item"
              className="rounded-card bg-card p-4 shadow-card"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Checkbox
                  className="h-11 w-11 shrink-0 justify-center"
                  aria-label={`选择第 ${i + 1} 条`}
                  checked={!!checked[i]}
                  onChange={(e) =>
                    setChecked((xs) => xs.map((x, j) => (j === i ? e.target.checked : x)))
                  }
                />
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={`第 ${i + 1} 条标题`}
                    value={it.title ?? ''}
                    maxLength={100}
                    onChange={(e) =>
                      setItems((xs) =>
                        xs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)),
                      )
                    }
                  />
                </div>
              </div>
              <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-xs text-fg-2">
                {it.content_md}
              </p>
              {dups.get(i)?.map((d) => (
                <p
                  key={d.entry_id}
                  data-testid="duplicate-hint"
                  className="mt-2 break-words text-xs text-orange-deep"
                >
                  可能与已有条目重复：《{d.title}》
                </p>
              ))}
            </li>
          ))}
        </ul>
      </div>
      {org.error && <ErrorText copyKey={org.error.key} vars={org.error.vars} />}
      {err === 'other' ? <ErrorText copyKey="common.error" /> : null}
      {err instanceof ApiError ? <ErrorText error={err} ctx="organize" /> : null}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        <span data-testid="picked" className="mr-auto text-xs text-fg-2">
          已选 {n}/{items.length}
        </span>
        <Button
          type="button"
          variant="ghost"
          className={touchTarget}
          disabled={org.running || org.exhausted}
          aria-busy={org.running || undefined}
          onClick={() => void reorganize()}
        >
          {org.running ? (
            <>
              <OrganizeBeads />
              <span data-copy-key="organize.running">{t('organize.running')}</span>
            </>
          ) : (
            '重新整理'
          )}
        </Button>
        <Button
          type="button"
          variant="secondary"
          className={touchTarget}
          onClick={() => {
            c.setSession(null);
            c.openDrawer(s.text ?? '');
          }}
        >
          返回编辑原文
        </Button>
        <Button
          type="button"
          data-testid="confirm-organize"
          className={touchTarget}
          disabled={!n || saving || missingCategory}
          onClick={() => void confirm()}
        >
          确认入库 {n} 条
        </Button>
      </footer>
    </section>
  );
}
