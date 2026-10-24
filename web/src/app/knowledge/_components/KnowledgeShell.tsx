'use client';
/** 知识库外壳：用 FE-A AppShell，只填栏 2（SpaceNav）和主区；右栏问老己归 FE-4。录入抽屉 / 新建空间弹窗挂在这里。 */
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/shell/AppShell';
import { AskPanel } from './AskPanel';
import { ComposerProvider } from './composer';
import { CreateSpaceDialog } from './CreateSpaceDialog';
import { EntryDrawer } from './EntryDrawer';
import { SpaceNav } from './SpaceNav';
import { kbHref } from './use-kb-selection';

export function KnowledgeShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <ComposerProvider>
      <AppShell secondary={<SpaceNav />} aside={<AskPanel />}>
        {children}
      </AppShell>
      <EntryDrawer />
      <CreateSpaceDialog onCreated={(id) => router.push(kbHref(id))} />
    </ComposerProvider>
  );
}
