'use client';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { request } from '@/lib/api/client';
import { qk } from '@/lib/api/hooks';
import { loginHref } from '@/lib/auth/routes';
import { ApiError } from '@/lib/errors';
import type { components } from '@/api/generated/schema';
import { Skeleton } from '@/components/ui/Skeleton';

export const PUBLIC_ROUTES = ['/login', '/help', '/terms', '/privacy'];
export const ONBOARDING_ROUTE = '/onboarding';
export type GuardDecision = 'ok' | 'login' | 'onboarding' | 'home' | 'pending';
/** 纯函数，便于测试：未登录 → /login；未引导 → /onboarding；已引导访问 /onboarding → 首页。 */
export function decide(
  path: string,
  me: { onboarded?: boolean } | undefined,
  error: unknown,
): GuardDecision {
  if (PUBLIC_ROUTES.some((p) => path.startsWith(p))) return 'ok';
  if (error instanceof ApiError && error.status === 401) return 'login';
  if (!me) return 'pending';
  if (!me.onboarded && !path.startsWith(ONBOARDING_ROUTE)) return 'onboarding';
  if (me.onboarded && path.startsWith(ONBOARDING_ROUTE)) return 'home';
  return 'ok';
}
/** 路由守卫（A1）：包在需要登录的布局外层。 */
export function RouteGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const router = useRouter();
  const isPublic = PUBLIC_ROUTES.some((p) => pathname.startsWith(p));
  const me = useQuery({
    queryKey: qk.me,
    queryFn: () => request<components['schemas']['Profile']>('get', '/me'),
    enabled: !isPublic,
    retry: false,
  });
  const d = decide(pathname, me.data, me.error);
  useEffect(() => {
    if (d === 'login') {
      const search = window.location.search;
      router.replace(loginHref(pathname + search));
    } else if (d === 'onboarding') router.replace(ONBOARDING_ROUTE);
    else if (d === 'home') router.replace('/knowledge');
  }, [d, pathname, router]);
  if (d === 'ok') return <>{children}</>;
  return <Skeleton className="m-6 h-32" />;
}
