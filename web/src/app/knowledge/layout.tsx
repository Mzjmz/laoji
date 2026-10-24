import { Suspense, type ReactNode } from 'react';
import { RouteGuard } from '@/components/shell/RouteGuard';
import { KnowledgeShell } from './_components/KnowledgeShell';

export default function KnowledgeLayout({ children }: { children: ReactNode }) {
  return (
    <RouteGuard>
      <Suspense>
        <KnowledgeShell>{children}</KnowledgeShell>
      </Suspense>
    </RouteGuard>
  );
}
