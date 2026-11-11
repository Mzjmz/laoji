'use client';
/**
 * 窄屏折叠（FE-7）。断点与 AppShell 一致：栏 2 从 lg(1024) 起在外壳，右栏从 xl(1280) 起。
 * 更窄时外壳用 hidden 把插槽拿掉，本线把同一块放进主区，避免改 FE-A 的 AppShell。
 */
import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Drawer } from '@/components/ui/Drawer';

export const SHELL_SECONDARY_MIN = 1024;
export const SHELL_ASIDE_MIN = 1280;
/** 没记过 laoji.shell.nav 时，≥此宽度默认展开，更窄默认收起。 */
export const SHELL_NAV_EXPAND_MIN = 1280;

/** 页面根：占满外壳主区，子元素不得把文档撑出横向滚动。 */
export const narrowPage = 'w-full min-w-0 overflow-x-hidden';
/** 原生 select 的最小内容宽度会按最长选项撑开，必须锁在父级里。 */
export const narrowSelect = 'w-full min-w-0 max-w-full';
/** 触控目标至少 44px（h-11）。FE-A Button 的 sm 是 h-8，调用处用这个补上。 */
export const touchTarget = 'min-h-11';
export const iconTarget = 'inline-flex h-11 w-11 shrink-0 items-center justify-center';

export function useMinWidth(px: number): boolean {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('resize', onChange);
      return () => window.removeEventListener('resize', onChange);
    },
    () => window.innerWidth >= px,
    () => false,
  );
}

/**
 * 窄屏下原侧栏/右栏的落点。
 * card：知识库仍直接展开。drawer：对话 / 读书会话，默认收起，点标题打开同一套抽屉。
 */
export function NarrowFold({
  title,
  testId,
  children,
  variant = 'card',
}: {
  title?: string;
  testId: string;
  children: ReactNode;
  variant?: 'card' | 'drawer';
}) {
  if (variant === 'drawer') {
    return (
      <NarrowDrawer title={title ?? ''} testId={testId}>
        {children}
      </NarrowDrawer>
    );
  }
  return (
    <section
      data-testid={testId}
      data-narrow-fold="1"
      className="w-full min-w-0 overflow-x-hidden rounded-card bg-card shadow-card"
    >
      {title ? <h2 className="flex min-h-11 items-center px-4 text-sm text-ink">{title}</h2> : null}
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** 会话列表抽屉。按钮名就是标题，打开后内容在 Drawer 里，遮罩关掉并卸载。 */
function NarrowDrawer({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div data-testid={testId} data-narrow-fold="1" className="w-full min-w-0 overflow-x-hidden">
      <button
        type="button"
        className={`flex w-full items-center px-4 text-left text-sm text-ink ${touchTarget}`}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {title}
      </button>
      <Drawer open={open} onClose={close} title={title}>
        {children}
      </Drawer>
    </div>
  );
}
