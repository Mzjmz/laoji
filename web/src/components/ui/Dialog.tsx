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
  className?: string;
  /** 抽屉样式（右侧滑出），Drawer 组件复用 */
  variant?: 'center' | 'drawer';
}
const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** 模态框：遮罩 rgba(0,0,0,.32)、focus trap、Esc 关闭、关闭后焦点还给触发元素。 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  initialFocusRef,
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
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab' && box) {
        const els = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (!els.length) return e.preventDefault();
        const [a, z] = [els[0], els[els.length - 1]];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          z.focus();
        } else if (!e.shiftKey && document.activeElement === z) {
          e.preventDefault();
          a.focus();
        }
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
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cn(
          'relative bg-card p-6 shadow-emboss-card focus:outline-none',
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

/** 右侧抽屉（P06 录入抽屉等）。 */
export const Drawer = (p: Omit<DialogProps, 'variant'>) => <Dialog {...p} variant="drawer" />;
