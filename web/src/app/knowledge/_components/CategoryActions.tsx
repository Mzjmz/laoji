'use client';
/**
 * 分类增 / 改 / 删。删除先不带 mode；收到 409 mode_required 时弹 S6：显示 entry_count，选「移到其他分类」或「一起删除」（AC-04-2）。
 * 拖拽排序见 SpaceActions.tsx（FE-3b）。
 */
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { CATEGORY_NAME_MAX, codePointLength } from '@/lib/code-point-length';
import { ApiError } from '@/lib/errors';
import { touchTarget } from '@/lib/responsive';
import {
  createCategory,
  deleteCategory,
  isModeRequired,
  limitOf,
  modeRequiredCountOf,
  renameCategory,
  type Category,
} from '@/lib/knowledge/api';

type Err = { key: 'category.limit' | 'common.error' | 'category.name_exists' };
const ErrLine = ({ e }: { e: Err }) => <ErrorText copyKey={e.key} />;
const nameTooLong = (name: string) => codePointLength(name.trim()) > CATEGORY_NAME_MAX;
const toErr = (e: unknown): Err =>
  e instanceof ApiError && e.code === 'CONFLICT_NAME_EXISTS'
    ? { key: 'category.name_exists' }
    : limitOf(e)?.resource === 'category'
      ? { key: 'category.limit' }
      : { key: 'common.error' };

export function useInvalidateKb() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['spaces'] });
    void qc.invalidateQueries({ queryKey: ['entries'] });
  };
}

export function NewCategory({ spaceId, full = false }: { spaceId: string; full?: boolean }) {
  const refresh = useInvalidateKb();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [err, setErr] = useState<Err | null>(null);
  if (full || !open)
    return (
      <>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="new-category"
          className={touchTarget}
          disabled={full}
          onClick={() => setOpen(true)}
        >
          + 新建分类
        </Button>
        {full && <ErrorText data-cell="S40" copyKey="category.limit" />}
      </>
    );
  const tooLong = nameTooLong(name);
  const submit = async () => {
    if (!name.trim() || tooLong) return;
    try {
      await createCategory(spaceId, name);
      refresh();
      setName('');
      setErr(null);
      setOpen(false);
    } catch (e) {
      setErr(toErr(e));
    }
  };
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input
        data-testid="new-category-name"
        aria-label="分类名"
        maxLength={CATEGORY_NAME_MAX}
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {tooLong && <ErrorText copyKey="common.too_long" />}
      {err && <ErrLine e={err} />}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          data-testid="new-category-submit"
          disabled={!name.trim() || tooLong}
        >
          确定
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          取消
        </Button>
      </div>
    </form>
  );
}

export function RenameCategory({ cat, onDone }: { cat: Category; onDone: () => void }) {
  const refresh = useInvalidateKb();
  const [name, setName] = useState(cat.name ?? '');
  const [err, setErr] = useState<Err | null>(null);
  const tooLong = nameTooLong(name);
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        if (tooLong) return;
        if (!name.trim() || name.trim() === cat.name) return onDone();
        try {
          await renameCategory(cat.id!, name);
          refresh();
          onDone();
        } catch (x) {
          setErr(toErr(x));
        }
      }}
    >
      <Input
        data-testid="rename-category-name"
        aria-label="分类新名称"
        maxLength={CATEGORY_NAME_MAX}
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {tooLong && <ErrorText copyKey="common.too_long" />}
      {err && <ErrLine e={err} />}
      <div className="flex gap-2">
        <Button type="submit" size="sm" data-testid="rename-category-submit" disabled={tooLong}>
          保存
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          取消
        </Button>
      </div>
    </form>
  );
}

/** 删除：先直接删；非空时服务端回 mode_required，再弹 S6 让用户选 */
export function useDeleteCategory(all: Category[]) {
  const refresh = useInvalidateKb();
  const askCancelRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<{ cat: Category; count: number } | null>(null);
  const [asking, setAsking] = useState<Category | null>(null);
  const [err, setErr] = useState<Err | null>(null);
  /** 先轻量确认（空分类也要二次确认，裁定） */
  const start = (cat: Category) => {
    setErr(null);
    setAsking(cat);
  };
  const run = async (cat: Category) => {
    setAsking(null);
    try {
      await deleteCategory(cat.id!);
      refresh();
    } catch (e) {
      if (isModeRequired(e))
        setPending({ cat, count: modeRequiredCountOf(e) ?? cat.entry_count ?? 0 });
      else setErr(toErr(e));
    }
  };
  const confirm = asking ? (
    <Dialog
      open
      onClose={() => setAsking(null)}
      labelId="delete-category-ask-label"
      initialFocusRef={askCancelRef}
      footer={
        <div className="flex justify-end gap-2">
          <Button
            ref={askCancelRef}
            type="button"
            variant="secondary"
            onClick={() => setAsking(null)}
          >
            取消
          </Button>
          <Button type="button" data-testid="delete-category-ask" onClick={() => void run(asking)}>
            删除
          </Button>
        </div>
      }
    >
      <p id="delete-category-ask-label" className="text-sm text-ink">
        确定删除分类「{asking.name}」？
      </p>
    </Dialog>
  ) : null;
  const dialog =
    confirm ??
    (pending ? (
      <DeleteCategoryDialog
        cat={pending.cat}
        count={pending.count}
        others={all.filter((c) => c.id !== pending.cat.id)}
        onClose={() => setPending(null)}
        onDone={() => {
          setPending(null);
          refresh();
        }}
      />
    ) : null);
  return { start, dialog, err: err ? <ErrLine e={err} /> : null };
}

function DeleteCategoryDialog({
  cat,
  count,
  others,
  onClose,
  onDone,
}: {
  cat: Category;
  count: number;
  others: Category[];
  onClose: () => void;
  onDone: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<'move' | 'delete_all' | null>(null);
  const [target, setTarget] = useState(others[0]?.id ?? '');
  const [err, setErr] = useState<Err | null>(null);
  const ok = mode === 'delete_all' || (mode === 'move' && !!target);
  const submit = async () => {
    if (!ok || !mode) return;
    try {
      await deleteCategory(
        cat.id!,
        mode === 'move' ? { mode, target_category_id: target } : { mode },
      );
      onDone();
    } catch (e) {
      setErr(toErr(e));
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`删除分类「${cat.name}」`}
      initialFocusRef={cancelRef}
      footer={
        <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
          <Button ref={cancelRef} type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            data-testid="delete-category-confirm"
            disabled={!ok}
            onClick={() => void submit()}
          >
            确认删除
          </Button>
        </div>
      }
    >
      <div data-cell="S6" className="flex flex-col gap-2 text-sm text-ink">
        <p data-testid="delete-category-count">分类下有 {count} 条，请选择处理方式</p>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name="mode"
            data-testid="mode-move"
            disabled={!others.length}
            checked={mode === 'move'}
            onChange={() => setMode('move')}
          />
          移到其他分类
        </label>
        {mode === 'move' && (
          <select
            aria-label="目标分类"
            data-testid="move-target"
            className="h-11 w-full min-w-0 max-w-full rounded border border-border bg-card px-4 text-sm text-ink"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name="mode"
            data-testid="mode-delete-all"
            checked={mode === 'delete_all'}
            onChange={() => setMode('delete_all')}
          />
          一起删除（{count} 条条目会被删除）
        </label>
        {err && <ErrLine e={err} />}
      </div>
    </Dialog>
  );
}
