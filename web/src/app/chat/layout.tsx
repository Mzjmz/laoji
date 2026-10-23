import { Suspense, type ReactNode } from 'react';
import { RouteGuard } from '@/components/shell/RouteGuard';
import { ChatShell } from './_components/ChatShell';

export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <RouteGuard>
      <Suspense>
        <ChatShell>{children}</ChatShell>
      </Suspense>
    </RouteGuard>
  );
}
