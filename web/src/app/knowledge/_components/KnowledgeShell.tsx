'use client';
/** 知识库外壳：用 FE-A AppShell，只填栏 2（SpaceNav）和主区；右栏问老己归 FE-4。录入抽屉 / 新建空间弹窗挂在这里。 */
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/shell/AppShell';
import {
  NarrowFold,
  SHELL_ASIDE_MIN,
  SHELL_SECONDARY_MIN,
  narrowPage,
  useMinWidth,
} from '@/lib/responsive';
import { AskPanel } from './AskPanel';
import { ComposerProvider } from './composer';
import { CreateSpaceDialog } from './CreateSpaceDialog';
import { EntryDrawer } from './EntryDrawer';
import { SpaceNav } from './SpaceNav';
import { kbHref } from './use-kb-selection';

export function KnowledgeShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  // TODO(FE-A): AppShell 在 <lg 隐藏栏 2、<xl 隐藏右栏，且没有打开入口。
  // 窄屏只能把 SpaceNav / AskPanel 放进主区。顶栏不换行、底部导航触控不足 44px，也要外壳改。
  const secondaryInShell = useMinWidth(SHELL_SECONDARY_MIN);
  const asideInShell = useMinWidth(SHELL_ASIDE_MIN);
  const spaces = <SpaceNav />;
  const ask = <AskPanel />;
  return (
    <ComposerProvider>
      <AppShell
        showAccount={false}
        secondary={secondaryInShell ? spaces : undefined}
        aside={asideInShell ? ask : undefined}
      >
        <div className={`flex flex-col gap-4 ${narrowPage}`}>
          {!secondaryInShell && (
            <NarrowFold title="空间与分类" testId="narrow-spaces">
              {spaces}
            </NarrowFold>
          )}
          {children}
          {!asideInShell && <NarrowFold testId="narrow-ask">{ask}</NarrowFold>}
        </div>
      </AppShell>
      <EntryDrawer />
      <CreateSpaceDialog onCreated={(id) => router.push(kbHref(id))} />
    </ComposerProvider>
  );
}
