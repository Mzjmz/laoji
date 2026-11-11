'use client';
/**
 * P04 分类栏右键菜单。右键、长按、Shift+F10 或 Alt+ArrowDown 打开；方向键在两项间移动。
 * Esc 关闭并把焦点还回打开前的元素。点外部关闭。「重命名」「删除」只转给 CategoryActions，不新增句子。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export const CATEGORY_LONG_PRESS_MS = 500;
const MOVE_SLOP_PX = 10;

export function CategoryContextMenu({
  children,
  onRename,
  onDelete,
}: {
  children: ReactNode;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);

  const clearTimer = () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };

  const show = (x: number, y: number) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !menuRef.current?.contains(active)) {
      returnTo.current = active;
    }
    setPos({ x, y });
    setOpen(true);
  };

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const dismiss = (e: Event) => {
      const node = e.target as Node | null;
      if (node && (rootRef.current?.contains(node) || menuRef.current?.contains(node))) return;
      returnTo.current = null;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
      );
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const back = returnTo.current;
        returnTo.current = null;
        setOpen(false);
        if (back?.isConnected) queueMicrotask(() => back.focus());
        return;
      }
      if (!items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const next = index < 0 ? 0 : (index + delta + items.length) % items.length;
        items[next]?.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        (e.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('click', dismiss);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('click', dismiss);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const closeAnd = (action: () => void) => {
    returnTo.current = null;
    setOpen(false);
    action();
  };

  /** jsdom 没有 PointerEvent。真浏览器用 pointer，否则用 touch，避免同一下记两次。 */
  const pointerReady = typeof PointerEvent !== 'undefined';
  const realPointer = (e: { nativeEvent: Event }) =>
    pointerReady && e.nativeEvent instanceof PointerEvent;

  const startPress = (x: number, y: number) => {
    clearTimer();
    origin.current = { x, y };
    timer.current = window.setTimeout(() => {
      timer.current = null;
      suppressClick.current = true;
      show(x, y);
    }, CATEGORY_LONG_PRESS_MS);
  };

  const movePress = (x: number, y: number) => {
    const start = origin.current;
    if (!start || timer.current == null) return;
    if (Math.hypot(x - start.x, y - start.y) > MOVE_SLOP_PX) clearTimer();
  };

  const cancelPress = () => {
    const pending = timer.current != null;
    clearTimer();
    if (pending) suppressClick.current = false;
  };

  return (
    <div
      ref={rootRef}
      className="min-w-0"
      onContextMenu={(e) => {
        e.preventDefault();
        show(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        const openKey =
          (e.key === 'F10' && e.shiftKey) ||
          e.key === 'ContextMenu' ||
          (e.key === 'ArrowDown' && e.altKey);
        if (!openKey) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        show(rect.left, rect.bottom);
      }}
      onClickCapture={(e) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (!realPointer(e)) return;
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') {
          suppressClick.current = false;
          return;
        }
        startPress(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (!realPointer(e)) return;
        movePress(e.clientX, e.clientY);
      }}
      onPointerUp={clearTimer}
      onPointerCancel={cancelPress}
      onTouchStart={(e) => {
        if (pointerReady) return;
        const t = e.touches[0];
        startPress(t?.clientX ?? 0, t?.clientY ?? 0);
      }}
      onTouchMove={(e) => {
        if (pointerReady) return;
        const t = e.touches[0];
        if (!t) return;
        movePress(t.clientX, t.clientY);
      }}
      onTouchEnd={clearTimer}
      onTouchCancel={cancelPress}
    >
      {children}
      {open && (
        // 菜单层用 z-20，低于对话框 z-40 和 toast z-50。UX90-01 的 --z-menu 合入后改成 var(--z-menu)。
        <div
          ref={menuRef}
          role="menu"
          aria-orientation="vertical"
          data-testid="category-context-menu"
          className="z-20 min-w-28 rounded bg-card py-1 shadow-card"
          style={{ position: 'fixed', left: pos.x, top: pos.y }}
        >
          <button
            type="button"
            role="menuitem"
            className="block min-h-11 w-full px-4 py-2 text-left text-sm text-ink"
            onClick={() => closeAnd(onRename)}
          >
            重命名
          </button>
          <button
            type="button"
            role="menuitem"
            className="block min-h-11 w-full px-4 py-2 text-left text-sm text-ink"
            onClick={() => closeAnd(onDelete)}
          >
            删除
          </button>
        </div>
      )}
    </div>
  );
}
