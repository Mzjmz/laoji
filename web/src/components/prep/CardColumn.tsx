'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { qk, usePublicConfig } from '@/lib/api/hooks';
import { deleteJobCard, getJobCard, listJobCards } from '@/lib/api/prep';
import { handleApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { limitsFrom } from '@/lib/prep/limits';
import type { PrepCard } from '@/lib/prep/types';
import { FormBridge } from './FormBridge';
import { STEPS } from './model';

export type MenuEdge = { top: number; bottom: number; left: number; right: number };

/** 菜单默认贴着「…」下缘、右缘对齐、宽 120。会压住新建岗位卡时改向上，但不越过顶栏下缘。 */
export function menuBox(input: {
  button: { top: number; bottom: number; right: number };
  menuHeight: number;
  newCard: MenuEdge | null;
  topLimit: number;
}): { top: number; left: number; placement: 'below' | 'above' } {
  const width = 120;
  const height = input.menuHeight > 0 ? input.menuHeight : 80;
  const left = input.button.right - width;
  const overlaps = (top: number) => {
    const card = input.newCard;
    if (!card) return false;
    const bottom = top + height;
    const right = left + width;
    return left < card.right && right > card.left && top < card.bottom && bottom > card.top;
  };
  let top = input.button.bottom;
  let placement: 'below' | 'above' = 'below';
  if (overlaps(top)) {
    top = input.button.top - height;
    placement = 'above';
  }
  if (top < input.topLimit) top = input.topLimit;
  if (overlaps(top) && input.newCard) {
    const tucked = input.newCard.top - height;
    if (tucked >= input.topLimit) {
      top = tucked;
      placement = 'above';
    }
  }
  return { top, left, placement };
}

export function CardColumn({
  items,
  selected,
  liveProgress,
  liveRunning = false,
  onSelect,
  onDeleted,
}: {
  items: PrepCard[];
  selected: string | null;
  liveProgress: number | null;
  liveRunning?: boolean;
  onSelect: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const cfg = usePublicConfig();
  // 与 PrepApp 共用 qk.jobCards。加载和失败画在左栏列表上，成功的 0 张仍走右侧 S30。
  const list = useQuery({
    queryKey: qk.jobCards,
    queryFn: () => listJobCards(),
  });
  const max = limitsFrom(cfg.data).jobCardsMax;
  const full = items.length >= max;
  const current = items.find((c) => c.id === selected);
  const [openSwitcher, setOpenSwitcher] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PrepCard | null>(null);
  const [editing, setEditing] = useState<PrepCard | null>(null);
  const [creating, setCreating] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const progress = liveProgress ?? current?.progress ?? 0;
  const hasCard = !!selected && selected !== '__new__';
  const questionsOpen = cfg.data?.feature_questions_enabled === true;
  const generating = (card: PrepCard) =>
    card.phase === 'running' ||
    card.analyze_status === 'generating' ||
    (card.id === selected && liveRunning);
  const openNew = () => {
    if (full) return;
    setCreating(true);
    setOpenSwitcher(false);
  };
  return (
    <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
      <button
        type="button"
        data-testid="switcher"
        aria-expanded={openSwitcher}
        className="flex items-center gap-2 rounded-pill bg-card px-4 py-2 text-left shadow-emboss-raised"
        onClick={() => setOpenSwitcher((v) => !v)}
      >
        <span className="text-xs text-fg-3">当前岗位</span>
        <span className="min-w-0 flex-1 truncate text-sm text-ink">
          {current
            ? `${current.title}${current.company ? ` · ${current.company}` : ''}`
            : list.isSuccess
              ? '还没有岗位卡'
              : ''}
        </span>
        <span aria-hidden>{openSwitcher ? '▴' : '▾'}</span>
      </button>
      {openSwitcher && (
        <div
          data-cell="J9"
          data-testid="switcher-panel"
          className="rounded bg-card p-2 shadow-card"
        >
          {items.map((c) => (
            <button
              key={c.id}
              type="button"
              className="block w-full py-1 text-left text-sm"
              onClick={() => {
                if (c.id) onSelect(c.id);
                setOpenSwitcher(false);
              }}
            >
              {c.title}
              {c.company ? <span className="ml-2 text-xs text-fg-3">{c.company}</span> : null}
            </button>
          ))}
          <Button type="button" data-testid="switcher-new" disabled={full} onClick={openNew}>
            新建岗位卡
          </Button>
        </div>
      )}
      <div>
        {list.isPending ? (
          <p
            data-testid="card-list-loading"
            data-copy-key="common.loading"
            className="mb-2 text-sm text-fg-3"
          >
            {t('common.loading')}
          </p>
        ) : list.isError ? (
          <div role="alert" data-testid="card-list-failed" className="mb-2 flex items-center gap-2">
            <span data-copy-key="common.load_failed" className="text-sm text-fg-2">
              {t('common.load_failed')}
            </span>
            <Button type="button" size="sm" variant="secondary" onClick={() => void list.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          <>
            <p className="mb-2 text-sm text-ink">我的岗位卡 {items.length} 张</p>
            <ul data-testid="card-list" className="flex flex-col gap-2">
              {items.map((c) => (
                <li
                  key={c.id}
                  className={
                    c.id === selected
                      ? 'relative rounded bg-primary-soft p-3'
                      : 'relative rounded bg-card p-3 shadow-card'
                  }
                >
                  <button
                    type="button"
                    className="block w-full pr-8 text-left"
                    onClick={() => c.id && onSelect(c.id)}
                  >
                    <span className="block text-sm text-ink">{c.title}</span>
                    <span className="text-xs text-fg-3">
                      {c.company || '未填公司'} · {c.has_resume ? '有简历' : '无简历'}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label="更多操作"
                    data-testid={`menu-${c.id}`}
                    className="absolute right-2 top-2 rounded-pill bg-muted px-2 text-fg-2"
                    onClick={() => setMenu(menu === c.id ? null : (c.id ?? null))}
                  >
                    ···
                  </button>
                  {menu === c.id && (
                    <CardMenu
                      card={c}
                      running={generating(c)}
                      onEdit={() => {
                        setMenu(null);
                        void openEditor(c, setEditing);
                      }}
                      onDelete={() => {
                        setPendingDelete(c);
                        setMenu(null);
                      }}
                      onClose={() => setMenu((cur) => (cur === c.id ? null : cur))}
                    />
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <Button
          type="button"
          className="mt-3 w-full"
          data-testid="new-card"
          disabled={full}
          onClick={openNew}
        >
          新建岗位卡
        </Button>
        {full && (
          <p
            data-cell="J15"
            data-copy-key="prep.job_cards_full"
            className="mt-2 text-xs text-pink-deep"
          >
            {t('prep.job_cards_full')}
          </p>
        )}
      </div>
      <section data-testid="prep-steps" className="rounded bg-card p-4 shadow-card">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-base text-ink">备战五步</span>
          {hasCard && (
            <span data-testid="progress" data-progress={progress} className="font-num text-primary">
              {progress}%
            </span>
          )}
        </div>
        <div className="mb-2 h-2 overflow-hidden rounded-pill bg-muted">
          <div
            className="h-2 rounded-pill bg-primary"
            style={{ width: `${hasCard ? progress : 0}%` }}
          />
        </div>
        <p className="mb-2 text-xs text-fg-3">① 拆解 + 匹配 + 清单都 ready 才算完成 → 100%</p>
        <ol className="flex flex-col gap-1 text-sm">
          {STEPS.map((label, i) =>
            i === 0 ? (
              <li key={label} className="flex items-center gap-2">
                <Link href="/prep" className="text-primary-deep" data-testid="step-1">
                  1 {label}
                </Link>
                {hasCard && progress === 100 && (
                  <span className="ml-auto text-xs text-fg-3">已完成</span>
                )}
              </li>
            ) : i === 1 ? (
              questionsOpen ? (
                <li key={label} className="flex items-center gap-2">
                  <Link href="/prep/questions" className="text-primary-deep" data-testid="step-2">
                    2 {label}
                  </Link>
                </li>
              ) : (
                <li key={label} className="flex items-center gap-2 text-fg-3">
                  <span data-coming-soon="true" data-testid="step-2" aria-disabled="true">
                    2 {label}
                    <span className="ml-2 text-xs" data-copy-key="prep.coming_soon">
                      {t('prep.coming_soon')}
                    </span>
                  </span>
                </li>
              )
            ) : (
              <li key={label} className="flex items-center gap-2 text-fg-3">
                <span data-coming-soon="true" data-testid={`step-${i + 1}`} aria-disabled="true">
                  {i + 1} {label}
                  <span className="ml-2 text-xs" data-copy-key="prep.coming_soon">
                    {t('prep.coming_soon')}
                  </span>
                </span>
              </li>
            ),
          )}
        </ol>
      </section>
      {pendingDelete && (
        <Dialog
          open
          onClose={() => setPendingDelete(null)}
          title={`删除「${pendingDelete.title ?? ''}」岗位卡？`}
          initialFocusRef={cancelRef}
          footer={
            <>
              <Button
                ref={cancelRef}
                variant="secondary"
                type="button"
                onClick={() => setPendingDelete(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                className="bg-pink-deep"
                onClick={() => {
                  const id = pendingDelete.id;
                  setPendingDelete(null);
                  if (id) void deleteCard(id, onDeleted);
                }}
              >
                确认删除
              </Button>
            </>
          }
        >
          <p data-cell="J18" data-copy-key="prep.delete_card_confirm">
            {t('prep.delete_card_confirm')}
          </p>
        </Dialog>
      )}
      {(creating || editing) && (
        <FormBridge
          mode={editing ? 'edit' : 'create'}
          card={editing}
          jobsFull={full}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          deleteDisabled={!!editing && generating(editing)}
          onDeleteCard={
            editing
              ? () => {
                  setPendingDelete(editing);
                  setEditing(null);
                }
              : undefined
          }
          onSaved={(card) => {
            setCreating(false);
            setEditing(null);
            if (card.id) onSelect(card.id);
          }}
        />
      )}
    </aside>
  );
}

function CardMenu({
  card,
  running,
  onEdit,
  onDelete,
  onClose,
}: {
  card: PrepCard;
  running: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const deleteReasonId = useId();
  const [box, setBox] = useState<{
    top: number;
    left: number;
    placement: 'below' | 'above';
  } | null>(null);
  useLayoutEffect(() => {
    const button = document.querySelector(`[data-testid="menu-${card.id}"]`);
    const menu = ref.current;
    if (!(button instanceof HTMLElement) || !menu) return;
    const b = button.getBoundingClientRect();
    const fresh = document.querySelector('[data-testid="new-card"]');
    const header = document.querySelector('header');
    const edge = fresh instanceof HTMLElement ? fresh.getBoundingClientRect() : null;
    const topLimit = header instanceof HTMLElement ? header.getBoundingClientRect().bottom : 0;
    setBox(
      menuBox({
        button: { top: b.top, bottom: b.bottom, right: b.right },
        menuHeight: menu.getBoundingClientRect().height || menu.offsetHeight,
        newCard: edge
          ? { top: edge.top, bottom: edge.bottom, left: edge.left, right: edge.right }
          : null,
        topLimit,
      }),
    );
  }, [card.id]);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      const button = document.querySelector(`[data-testid="menu-${card.id}"]`);
      if (button instanceof HTMLElement && button.contains(target)) return;
      onClose();
    };
    const onScroll = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [card.id, onClose]);
  return (
    <div
      ref={ref}
      role="menu"
      data-testid={`card-menu-${card.id}`}
      data-menu-placement={box?.placement ?? 'below'}
      className="fixed z-20 w-[120px] rounded bg-card py-1 shadow-card"
      style={box ? { top: `${box.top}px`, left: `${box.left}px` } : { top: '-9999px', left: '0px' }}
    >
      <button type="button" className="block w-full px-4 py-2 text-left text-sm" onClick={onEdit}>
        编辑
      </button>
      {/* disabled 按钮收不到 hover，原因挂在外层，读屏走 aria-describedby。 */}
      <span className="block" title={running ? t('prep.task_in_progress') : undefined}>
        <button
          type="button"
          className="block w-full px-4 py-2 text-left text-sm text-pink-deep disabled:opacity-50"
          disabled={running}
          aria-disabled={running ? true : undefined}
          aria-describedby={running ? deleteReasonId : undefined}
          onClick={onDelete}
        >
          删除
        </button>
      </span>
      {running ? (
        <span id={deleteReasonId} className="sr-only" data-copy-key="prep.task_in_progress">
          {t('prep.task_in_progress')}
        </span>
      ) : null}
    </div>
  );
}

async function openEditor(summary: PrepCard, setEditing: (card: PrepCard) => void) {
  if (!summary.id) {
    setEditing(summary);
    return;
  }
  try {
    const full = await getJobCard(summary.id);
    setEditing(full);
  } catch {
    setEditing(summary);
  }
}

async function deleteCard(id: string, onDeleted: (id: string) => void) {
  try {
    await deleteJobCard(id);
    onDeleted(id);
  } catch (e) {
    handleApiError(e, 'prep', { 功能: '岗位解析' });
  }
}
