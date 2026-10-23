import { Suspense, type ReactNode } from 'react';
import { RouteGuard } from '@/components/shell/RouteGuard';

export default function ReadingLayout({ children }: { children: ReactNode }) {
  return (
    <RouteGuard>
      <Suspense>{children}</Suspense>
    </RouteGuard>
  );
}
