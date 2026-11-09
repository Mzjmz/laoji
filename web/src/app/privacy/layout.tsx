import type { ReactNode } from 'react';
import { RouteGuard } from '@/components/shell/RouteGuard';

/** /privacy 已在 PUBLIC_ROUTES。未登录直接看，不请求 /me。 */
export default function PrivacyLayout({ children }: { children: ReactNode }) {
  return <RouteGuard>{children}</RouteGuard>;
}
