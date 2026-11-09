'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NicknameForm } from '@/components/settings/NicknameForm';
import { qk } from '@/lib/api/hooks';
import { getMe } from '@/lib/auth/api';
import { cn } from '@/lib/utils';
import { XiaojiMini } from '@/components/ui/Xiaoji';
import { TrialBridgeNotice } from './trial-bridge';
import { bindSearchShortcut, handleSearchShortcut } from './search-shortcut';

/* eslint-disable @next/next/no-img-element -- 静态导航图标；顶栏头像是签名 URL */
export const NAV = [
  { href: '/knowledge', label: '知识库', icon: '/assets/ic-kb.png' },
  { href: '/chat', label: '对话', icon: '/assets/ic-chat.png' },
  { href: '/prep', label: '面试准备', icon: '/assets/ic-read.png' },
  { href: '/reading', label: '读书', icon: '/assets/ic-read.png' },
  { href: '/settings', label: '设置', icon: '/assets/ic-set.png' },
] as const;

export interface AppShellProps {
  /** 栏 2（空间/分类、会话列表等），可空 */
  secondary?: ReactNode;
  /** 右栏（问老己等），可空 */
  aside?: ReactNode;
  /** 顶栏右侧（QuotaBadge、头像等） */
  topRight?: ReactNode;
  /**
   * 主区顶部的昵称表单。默认开：长度测试直接渲染 AppShell（不传 props）并查找「昵称」。
   * 知识库、对话、读书、面试准备传 false；设置页自己放 NicknameForm。
   */
  showAccount?: boolean;
  children: ReactNode;
}
/** 昵称的第一个 Unicode 码点。空白昵称没有码点。 */
function firstCodePoint(nickname: string): string {
  const point = nickname.codePointAt(0);
  return point === undefined ? '' : String.fromCodePoint(point);
}

/**
 * 顶栏右侧 40px 圆形头像（design-v7）。额度在前，头像在后。
 * 有 avatar_url 时出图，alt 是昵称；否则出昵称首个码点，底 `--primary-soft`、字 `--primary`。
 * 可访问名称都是昵称。没有图也没有码点时不渲染。
 */
function TopbarAvatar({ nickname, avatarUrl }: { nickname: string; avatarUrl: string }) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={nickname}
        width={40}
        height={40}
        data-testid="topbar-nickname"
        className="h-10 w-10 shrink-0 rounded-pill object-cover"
      />
    );
  }
  const initial = firstCodePoint(nickname);
  if (!initial) return null;
  return (
    <span
      role="img"
      aria-label={nickname}
      data-testid="topbar-nickname"
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-pill bg-primary-soft text-base text-primary"
    >
      {initial}
    </span>
  );
}

/** 全局外壳（FE2-疑问裁定 A1）：顶栏 + 左主导航 + 栏 2 + 主区 + 右栏四个插槽。顶栏 min-w-0 可换行，长 QuotaBadge 不撑出横向滚动。 */
export function AppShell({
  secondary,
  aside,
  topRight,
  children,
  showAccount = true,
}: AppShellProps) {
  const path = usePathname() ?? '';
  const router = useRouter();
  const pathRef = useRef(path);
  const pushRef = useRef(router.push);
  pathRef.current = path;
  pushRef.current = router.push;
  // C7d/Q3-03：每个外壳只登记一次。路径和 push 从 ref 读，避免重复绑定。
  useEffect(() => {
    return bindSearchShortcut((event) => {
      handleSearchShortcut(event, pathRef.current, (href) => {
        pushRef.current(href);
      });
    });
  }, []);
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const nickname = me.data?.nickname?.trim() ?? '';
  const avatarUrl = me.data?.avatar_url?.trim() ?? '';
  return (
    <div className="flex min-h-screen min-w-0 flex-col">
      <TrialBridgeNotice />
      <header className="flex min-h-16 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-card px-6 shadow-card">
        <Link href="/knowledge" className="flex shrink-0 items-center gap-2 text-base text-ink">
          <XiaojiMini />
          老己
        </Link>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-4">
          {topRight}
          <TopbarAvatar nickname={nickname} avatarUrl={avatarUrl} />
        </div>
      </header>
      <div className="flex flex-1">
        <nav
          aria-label="主导航"
          className="hidden w-24 shrink-0 flex-col gap-2 bg-card py-4 md:flex"
        >
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={path.startsWith(n.href) ? 'page' : undefined}
              className={cn(
                'mx-2 flex flex-col items-center gap-1 rounded py-2 text-xs text-fg-2',
                path.startsWith(n.href) && 'bg-primary-soft text-primary-deep shadow-rail-active',
              )}
            >
              <img src={n.icon} alt="" aria-hidden width={32} height={32} />
              {n.label}
            </Link>
          ))}
        </nav>
        {secondary && (
          <section className="hidden w-64 shrink-0 border-r border-border bg-muted lg:block">
            {secondary}
          </section>
        )}
        <main className="min-w-0 flex-1 p-6">
          {showAccount ? (
            <div className="mb-6">
              <NicknameForm />
            </div>
          ) : null}
          {children}
        </main>
        {aside && (
          <aside className="hidden w-80 shrink-0 border-l border-border bg-card xl:block">
            {aside}
          </aside>
        )}
      </div>
      <nav
        aria-label="底部导航"
        className="sticky bottom-0 flex justify-around bg-card py-2 shadow-card md:hidden"
      >
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={path.startsWith(n.href) ? 'page' : undefined}
            className="inline-flex min-h-11 min-w-11 items-center justify-center text-xs text-fg-2"
          >
            {n.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
