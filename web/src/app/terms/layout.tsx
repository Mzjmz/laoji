import type { ReactNode } from 'react';
import { RouteGuard } from '@/components/shell/RouteGuard';

/** /terms 已在 PUBLIC_ROUTES。未登录直接看，不请求 /me。 */
export default function TermsLayout({ children }: { children: ReactNode }) {
  return <RouteGuard>{children}</RouteGuard>;
}
