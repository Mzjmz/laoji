'use client';
/**
 * FE-3b：分类拖拽排序（AC-04-5，PUT /spaces/{id}/categories/order）+ 删除空间（AC-04-4/6，回传空间名）
 * + 重命名空间（读书空间也可以）。空间删除后端卡在 0009，当前只对 mock。
 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { SPACE_NAME_MAX, codePointLength } from '@/lib/code-point-length';
import { ApiError } from '@/lib/errors';
import type { CopyKey } from '@/lib/i18n';
import {
  deleteSpace,
  limitOf,
  reorderCategories,
  updateSpace,
  type Category,
  type Space,
} from '@/lib/knowledge/api';
import { kqk } from '@/lib/knowledge/queries';
import { touchTarget } from '@/lib/responsive';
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
        className="min-h-11 min-w-11"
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

/** 重命名空间（含读书空间）。校验与新建空间相同；409 时输入框下 space.name_exists，确认置灰。 */
export function RenameSpace({ space }: { space: Space }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(space.name ?? '');
  const [errKey, setErrKey] = useState<CopyKey | null>(null);
  const [badName, setBadName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const current = (space.name ?? '').trim();
  const tooLong = codePointLength(trimmed) > SPACE_NAME_MAX;
  const unchanged = trimmed === current;
  const close = () => {
    setOpen(false);
    setName(space.name ?? '');
    setErrKey(null);
    setBadName(null);
  };
  const submit = async () => {
    if (!space.id || !trimmed || busy || tooLong || unchanged) return;
    setBusy(true);
    try {
      await updateSpace(space.id, { name: trimmed });
      close();
      await qc.invalidateQueries({ queryKey: kqk.spaces });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT_NAME_EXISTS') {
        setErrKey('space.name_exists');
        setBadName(trimmed);
      } else if (limitOf(e)?.resource === 'space') setErrKey('space.limit');
      else setErrKey('common.error');
    } finally {
      setBusy(false);
    }
  };
  const disabled =
    !trimmed || busy || tooLong || unchanged || trimmed === badName || errKey === 'space.limit';
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-testid="rename-space"
        aria-label={`重命名 ${space.name ?? ''}`}
        className={touchTarget}
        onClick={() => {
          setName(space.name ?? '');
          setErrKey(null);
          setBadName(null);
          setOpen(true);
        }}
      >
        重命名
      </Button>
      {open && (
        <Dialog
          open
          onClose={close}
          title="重命名"
          footer={
            <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={close}>
                取消
              </Button>
              <Button
                type="button"
                data-testid="rename-space-submit"
                disabled={disabled}
                onClick={() => void submit()}
              >
                保存
              </Button>
            </div>
          }
        >
          <div data-cell="S38" className="flex flex-col gap-2">
            <Input
              data-testid="rename-space-name"
              aria-label="空间名"
              maxLength={SPACE_NAME_MAX}
              value={name}
              aria-invalid={!!errKey && trimmed === badName}
              onChange={(e) => {
                setName(e.target.value);
                if (errKey === 'space.name_exists') setErrKey(null);
              }}
            />
            {tooLong && <ErrorText data-testid="rename-space-error" copyKey="common.too_long" />}
            {!tooLong && errKey && <ErrorText data-testid="rename-space-error" copyKey={errKey} />}
          </div>
        </Dialog>
      )}
    </>
  );
}
