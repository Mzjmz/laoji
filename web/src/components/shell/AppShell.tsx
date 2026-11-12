'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NicknameForm } from '@/components/settings/NicknameForm';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { qk, type QuotaKey } from '@/lib/api/hooks';
import { getMe } from '@/lib/auth/api';
import { SHELL_NAV_EXPAND_MIN } from '@/lib/responsive';
import { cn } from '@/lib/utils';
import { XiaojiMini } from '@/components/ui/Xiaoji';
import { TrialBridgeNotice } from './trial-bridge';
import { bindSearchShortcut, handleSearchShortcut } from './search-shortcut';

/* eslint-disable @next/next/no-img-element -- 静态导航图标；顶栏头像是签名 URL */
export const NAV_STORAGE_KEY = 'laoji.shell.nav';
const NAV_CHANGE = 'laoji-shell-nav-change';

export const NAV = [
  { href: '/knowledge', label: '知识库', icon: '/assets/ic-kb.png' },
  { href: '/chat', label: '对话', icon: '/assets/ic-chat.png' },
  { href: '/reading', label: '读书', icon: '/assets/ic-read.png' },
  { href: '/prep', label: '面试准备', icon: '/assets/ic-read.png' },
] as const;

export interface AppShellProps {
  /** 栏 2（空间/分类、会话列表等），可空 */
  secondary?: ReactNode;
  /** 右栏（问老己等），可空 */
  aside?: ReactNode;
  /** 顶栏右侧、配额芯片之后。不要再塞第二枚配额芯片。 */
  topRight?: ReactNode;
  /** 本页顶栏配额。壳只在这一处渲染。 */
  quotaKeys?: readonly QuotaKey[];
  /** 配额槽 test id。对话页沿用 chat-topbar。 */
  quotaTestId?: string;
  /** chat：会话列表用 --shell-chat-list（280px）。默认仍是 256px，知识库空间树不改。 */
  secondarySize?: 'default' | 'chat';
  /** 顶栏页面标题。 */
  title?: ReactNode;
  /**
   * 主区顶部的昵称表单。默认开：长度测试直接渲染 AppShell（不传 props）并查找「昵称」。
   * 知识库、对话、读书、面试准备传 false；设置页自己放 NicknameForm。
   */
  showAccount?: boolean;
  children: ReactNode;
}

function readNavCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  const stored = window.localStorage.getItem(NAV_STORAGE_KEY);
  if (stored === 'collapsed') return true;
  if (stored === 'expanded') return false;
  return window.innerWidth < SHELL_NAV_EXPAND_MIN;
}

function subscribeNav(onChange: () => void) {
  window.addEventListener('resize', onChange);
  window.addEventListener(NAV_CHANGE, onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener(NAV_CHANGE, onChange);
  };
}

function navCollapsedOnServer() {
  return false;
}

function writeNavCollapsed(collapsed: boolean) {
  window.localStorage.setItem(NAV_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded');
  window.dispatchEvent(new Event(NAV_CHANGE));
}

/** 昵称的第一个 Unicode 码点。空白昵称没有码点。 */
function firstCodePoint(nickname: string): string {
  const point = nickname.codePointAt(0);
  return point === undefined ? '' : String.fromCodePoint(point);
}

/** 字母或十进制数字。`.` `-` `_` `+` 以及其它符号都不算。 */
function isEmailMarkChar(char: string): boolean {
  return /^[\p{L}\p{Nd}]$/u.test(char);
}

/**
 * 邮箱 @ 前本地部分的前两个字母或数字，转大写。
 * 跳过 `.` `-` `_` `+` 等符号。不足两位就取已有的一位；一个都没有则返回空串。
 */
export function emailInitials(email: string): string {
  const local = email.split('@')[0] ?? '';
  let mark = '';
  for (const char of local) {
    if (!isEmailMarkChar(char)) continue;
    mark += char.toUpperCase();
    if (mark.length >= 2) return mark.slice(0, 2);
  }
  return mark;
}

/**
 * 顶栏用户菜单。有图时 24px 头像，alt 是昵称；否则昵称首个码点；再没有则邮箱缩写。
 * 可访问名称是昵称。顶栏不写邮箱全文。没有图、没有码点、也没有缩写时仍可打开菜单。
 */
function UserMenu({
  nickname,
  avatarUrl,
  email,
}: {
  nickname: string;
  avatarUrl: string;
  email: string;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const initial = firstCodePoint(nickname);
  const mark = emailInitials(email);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="user-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={nickname || '用户菜单'}
        className={cn(
          'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-pill bg-muted px-2',
          'focus-visible:outline-none focus-visible:shadow-ring-focus',
        )}
        onClick={() => setOpen((value) => !value)}
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={nickname}
            width={24}
            height={24}
            data-testid="topbar-nickname"
            className="h-6 w-6 shrink-0 rounded-pill object-cover"
          />
        ) : initial ? (
          <span
            role="img"
            aria-label={nickname}
            data-testid="topbar-nickname"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-pill bg-primary-soft text-sm text-primary"
          >
            {initial}
          </span>
        ) : mark ? (
          <span
            role="img"
            aria-label={mark}
            data-testid="topbar-nickname"
            className={cn(
              'flex h-6 w-6 min-h-6 min-w-6 max-h-6 max-w-6 shrink-0 items-center justify-center overflow-hidden',
              'whitespace-nowrap rounded-pill bg-primary-soft text-sm leading-none text-primary',
            )}
          >
            {mark}
          </span>
        ) : null}
        <span aria-hidden className="text-xs text-fg-2">
          ▾
        </span>
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          data-testid="user-menu-panel"
          className="absolute right-0 top-full z-[var(--z-menu)] mt-1 rounded bg-card py-1 shadow-card"
        >
          <Link
            role="menuitem"
            href="/settings"
            data-testid="user-menu-settings"
            className="flex min-h-11 items-center px-4 text-sm text-ink"
            onClick={() => setOpen(false)}
          >
            设置
          </Link>
        </div>
      ) : null}
    </>
  );
}

/** 全局外壳：导航柱（Logo + 四项）+ 顶栏（标题、配额、用户菜单）+ 栏 2 + 主区 + 右栏。 */
export function AppShell({
  secondary,
  aside,
  topRight,
  quotaKeys,
  quotaTestId = 'shell-quota',
  secondarySize = 'default',
  title,
  children,
  showAccount = true,
}: AppShellProps) {
  const path = usePathname() ?? '';
  const router = useRouter();
  const pathRef = useRef(path);
  const pushRef = useRef(router.push);
  pathRef.current = path;
  pushRef.current = router.push;
  const collapsed = useSyncExternalStore(subscribeNav, readNavCollapsed, navCollapsedOnServer);
  // C7d/Q3-03：每个外壳只登记一次。路径和 push 从 ref 读，避免重复绑定。
  useEffect(() => {
    return bindSearchShortcut((event) => {
      handleSearchShortcut(event, pathRef.current, (href) => {
        pushRef.current(href);
      });
    });
  }, []);
  const toggleNav = () => writeNavCollapsed(!collapsed);
  const me = useQuery({ queryKey: qk.me, queryFn: getMe, retry: false });
  const nickname = me.data?.nickname?.trim() ?? '';
  const avatarUrl = me.data?.avatar_url?.trim() ?? '';
  const email = me.data?.email?.trim() ?? '';
  const showQuota = (quotaKeys?.length ?? 0) > 0 || topRight != null;
  return (
    <div className="flex min-h-screen min-w-0 flex-col">
      <TrialBridgeNotice />
      <div className="flex min-h-0 min-w-0 flex-1">
        <nav
          aria-label="主导航"
          data-testid="shell-nav"
          data-collapsed={collapsed ? '1' : '0'}
          className="hidden w-58 shrink-0 flex-col bg-card md:flex"
          style={collapsed ? { width: 'var(--shell-nav-collapsed)' } : undefined}
        >
          <Link
            href="/knowledge"
            className={cn(
              'flex h-[var(--shell-header-height)] shrink-0 items-center text-base font-bold text-ink',
              collapsed ? 'justify-center' : 'gap-2 pl-4',
            )}
          >
            <XiaojiMini />
            {collapsed ? null : '老己'}
          </Link>
          <div className={cn('flex min-h-0 flex-1 flex-col gap-1', collapsed ? 'px-2' : 'px-4')}>
            {NAV.map((item) => {
              const active = path.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex h-10 items-center gap-2 rounded-pill text-sm text-fg-2',
                    collapsed ? 'justify-center px-0' : 'px-4',
                    active && 'bg-primary font-bold text-primary-fg shadow-emboss-primary',
                  )}
                >
                  <img src={item.icon} alt="" aria-hidden width={16} height={16} />
                  {collapsed ? null : item.label}
                </Link>
              );
            })}
          </div>
          <button
            type="button"
            data-testid="nav-collapse"
            aria-label={collapsed ? '展开' : '折叠'}
            aria-expanded={!collapsed}
            className={cn(
              'mb-2 flex h-10 items-center gap-2 rounded-pill text-sm text-fg-2',
              collapsed ? 'mx-2 justify-center' : 'mx-4 px-4',
            )}
            onClick={toggleNav}
          >
            <span aria-hidden>{collapsed ? '›' : '‹'}</span>
            {collapsed ? null : '折叠'}
          </button>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <header
            className="relative z-[var(--z-sticky)] flex min-h-[var(--shell-header-height)] min-w-0 flex-wrap items-center gap-x-4 gap-y-2 bg-card"
            style={{ paddingInline: 'var(--shell-topbar-pad)' }}
          >
            {title != null && title !== '' ? (
              <p data-testid="shell-title" className="min-w-0 text-base font-bold text-ink">
                {title}
              </p>
            ) : null}
            <div className="relative ml-auto flex min-w-0 flex-wrap items-center justify-end gap-4">
              {showQuota ? (
                <div
                  data-testid={quotaTestId}
                  className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2"
                >
                  {quotaKeys?.map((key) => (
                    <QuotaBadge
                      key={key}
                      quotaKey={key}
                      className="min-w-0 max-w-full flex-wrap whitespace-normal break-words"
                    />
                  ))}
                  {topRight}
                </div>
              ) : null}
              <UserMenu nickname={nickname} avatarUrl={avatarUrl} email={email} />
            </div>
          </header>
          <div className="flex min-h-0 min-w-0 flex-1">
            {secondary && (
              <section
                className="hidden w-64 shrink-0 border-r border-border bg-muted lg:block"
                style={secondarySize === 'chat' ? { width: 'var(--shell-chat-list)' } : undefined}
              >
                {secondary}
              </section>
            )}
            <main className="min-w-0 flex-1 p-4">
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
        </div>
      </div>
      <nav
        aria-label="底部导航"
        className="sticky bottom-0 flex justify-around bg-card py-2 shadow-card md:hidden"
      >
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={path.startsWith(item.href) ? 'page' : undefined}
            className="inline-flex min-h-11 min-w-11 flex-col items-center justify-center text-xs text-fg-2"
          >
            <img src={item.icon} alt="" aria-hidden width={16} height={16} />
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
