'use client';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** 打开时聚焦的元素（确认框传「取消」等安全按钮的 ref）；默认第一个可聚焦元素 */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** 没有 title 时，用页面上已有文案元素的 id 作为对话框名字 */
  labelId?: string;
  className?: string;
  /** 抽屉样式（右侧滑出），Drawer 组件复用 */
  variant?: 'center' | 'drawer';
}
const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** 模态框：遮罩 rgba(0,0,0,.32)、role=dialog、aria-modal、aria-labelledby、焦点陷阱、Esc 关闭后焦点还给触发元素。 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  initialFocusRef,
  labelId,
  className,
  variant = 'center',
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // 焦点只在打开时设置。onClose 经常是内联函数，和焦点放在同一个 effect 里时，
  // 父组件重绘会重跑 effect，把嵌套确认框里已落到安全按钮上的焦点抢走。
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const box = ref.current;
    const first = initialFocusRef?.current ?? box?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box)?.focus();
    return () => {
      prev?.focus?.();
    };
  }, [open, initialFocusRef]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const box = ref.current;
      if (!box) return;
      // 嵌套时只让最上层处理键盘，避免外层把 Tab / Esc 抢走。
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== box) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const els = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.closest('[role="dialog"]') === box,
      );
      if (!els.length) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      const first = els[0];
      const last = els[els.length - 1];
      if (!first || !last) return;
      const inside = !!active && box.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center">
      <div
        className="absolute inset-0"
        style={{ background: 'rgba(0,0,0,.32)' }}
        aria-hidden
        onClick={onClose}
        data-testid="dialog-overlay"
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : labelId}
        tabIndex={-1}
        className={cn(
          'relative bg-card p-6 shadow-emboss-card focus:outline-none focus-visible:shadow-ring-focus',
          variant === 'drawer'
            ? 'ml-auto h-full w-full max-w-md overflow-y-auto'
            : 'w-full max-w-md rounded',
          className,
        )}
      >
        {title && (
          <h2 id={titleId} className="mb-4 text-base font-ui text-ink">
            {title}
          </h2>
        )}
        <div className="text-sm text-fg-2">{children}</div>
        {footer && <div className="mt-6 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}
