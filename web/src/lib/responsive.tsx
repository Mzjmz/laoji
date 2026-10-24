'use client';
/**
 * 窄屏折叠（FE-7）。断点与 AppShell 一致：栏 2 从 lg(1024) 起在外壳，右栏从 xl(1280) 起。
 * 更窄时外壳用 hidden 把插槽拿掉，本线把同一块放进主区，避免改 FE-A 的 AppShell。
 */
import { useSyncExternalStore, type ReactNode } from 'react';

export const SHELL_SECONDARY_MIN = 1024;
export const SHELL_ASIDE_MIN = 1280;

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

/** 窄屏下原侧栏/右栏的落点。标题可空，避免和面板自己的标题重复。 */
export function NarrowFold({
  title,
  testId,
  children,
}: {
  title?: string;
  testId: string;
  children: ReactNode;
}) {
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
