'use client';
/**
 * FE-3b：分类拖拽排序（AC-04-5，PUT /spaces/{id}/categories/order）+ 删除空间（AC-04-4/6，回传空间名）。
 * 空间删除后端卡在 0009，当前只对 mock。
 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { deleteSpace, reorderCategories, type Category, type Space } from '@/lib/knowledge/api';
import { kqk } from '@/lib/knowledge/queries';
import { kbHref } from './use-kb-selection';

/** 读书等系统空间没有删除入口（AC-04-4） */
export const canDeleteSpace = (s: Space) => !s.is_system && s.type !== 'reading';

/** 把 from 移到 to 的位置，返回新的 id 顺序 */
export function moveId(ids: string[], from: string, to: string): string[] {
  const i = ids.indexOf(from);
  const j = ids.indexOf(to);
  if (i < 0 || j < 0 || i === j) return ids;
  const next = [...ids];
  next.splice(i, 1);
  next.splice(j, 0, from);
  return next;
}

/** 原生 HTML5 拖拽：乐观更新缓存，失败回滚并刷新 */
export function useCategoryDrag(spaceId: string, cats: Category[]) {
  const qc = useQueryClient();
  const [dragging, setDragging] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const drop = async (target: string) => {
    const from = dragging;
    setDragging(null);
    if (!from) return;
    const ids = cats.map((c) => c.id!);
    const next = moveId(ids, from, target);
    if (next === ids) return;
    const key = kqk.categories(spaceId);
    const prev = qc.getQueryData<Category[]>(key);
    qc.setQueryData<Category[]>(
      key,
      next.map((id, i) => ({ ...cats.find((c) => c.id === id)!, sort: i })),
    );
    setFailed(false);
    try {
      await reorderCategories(spaceId, next);
    } catch {
      qc.setQueryData(key, prev);
      setFailed(true);
    } finally {
      void qc.invalidateQueries({ queryKey: key });
    }
  };
  const itemProps = (id: string) => ({
    draggable: true,
    'data-dragging': dragging === id ? 'true' : undefined,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer?.setData('text/plain', id);
      setDragging(id);
    },
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      void drop(id);
    },
    onDragEnd: () => setDragging(null),
  });
  return { itemProps, err: failed ? <ErrorText copyKey="common.error" /> : null };
}

/** 删除空间：输入空间名完全一致才可确认（AC-04-6） */
export function DeleteSpace({ space }: { space: Space }) {
  const qc = useQueryClient();
  const router = useRouter();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!canDeleteSpace(space)) return null;
  const close = () => {
    setOpen(false);
    setName('');
    setFailed(false);
  };
  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await deleteSpace(space.id!, name);
      close();
      router.push(kbHref());
      await qc.invalidateQueries({ queryKey: kqk.spaces });
      void qc.invalidateQueries({ queryKey: ['entries'] });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="delete-space"
        onClick={() => setOpen(true)}
      >
        删除空间
      </Button>
      {open && (
        <Dialog
          open
          onClose={close}
          labelId="delete-space-label"
          initialFocusRef={cancelRef}
          footer={
            <div className="flex justify-end gap-2">
              <Button ref={cancelRef} type="button" variant="secondary" onClick={close}>
                取消
              </Button>
              <Button
                type="button"
                data-testid="delete-space-confirm"
                disabled={busy || name !== space.name}
                onClick={() => void confirm()}
              >
                删除
              </Button>
            </div>
          }
        >
          <p id="delete-space-label" className="text-sm text-ink">
            删除空间「{space.name}」会同时删除其中的分类和条目。请输入空间名确认：
          </p>
          <Input
            className="mt-2"
            data-testid="delete-space-name"
            aria-label="空间名"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {failed && <ErrorText copyKey="common.error" className="mt-2" />}
        </Dialog>
      )}
    </>
  );
}
