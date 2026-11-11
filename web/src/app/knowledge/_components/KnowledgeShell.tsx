'use client';
/** 知识库外壳：用 FE-A AppShell，只填栏 2（SpaceNav）和主区；右栏问老己归 FE-4。录入抽屉 / 新建空间弹窗挂在这里。 */
import { useId, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/shell/AppShell';
import { NarrowFold, SHELL_SECONDARY_MIN, narrowPage, useMinWidth } from '@/lib/responsive';
import { useSpaces } from '@/lib/knowledge/queries';
import { AskPanel } from './AskPanel';
import { ComposerProvider } from './composer';
import { CreateSpaceDialog } from './CreateSpaceDialog';
import { EntryDrawer } from './EntryDrawer';
import { SpaceNav } from './SpaceNav';
import { kbHref, useKbSelection } from './use-kb-selection';

/** 知识库右栏从 1600 起并排。全局 SHELL_ASIDE_MIN 仍是 1280，本页单独取断点。 */
export const KB_ASIDE_MIN = 1600;

/**
 * 低于 1600 时问老己收成主区底部 40px 折叠栏（kb-1280 的「问老己 ▸」）。
 * NarrowFold 的 card 会直接展开面板，drawer 是整页抽屉，对不上这条栏；responsive.tsx 本单不改。
 */
function AskFold({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const panelId = useId();
  return (
    <section
      data-testid="narrow-ask"
      data-narrow-fold="1"
      className="mt-auto w-full min-w-0 shrink-0 overflow-x-hidden"
    >
      <button
        type="button"
        className="flex h-10 w-full items-center justify-between rounded-card bg-card px-4 text-sm font-bold text-ink shadow-card"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        问老己
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={open ? 'rotate-90' : undefined}
        >
          <path d="M6 3l5 5-5 5" fill="currentColor" />
        </svg>
      </button>
      <div id={panelId} className={open ? 'min-w-0' : 'hidden min-w-0'}>
        {children}
      </div>
    </section>
  );
}

export function KnowledgeShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  // 栏 2 仍从 1024 起放进外壳。问老己低于 KB_ASIDE_MIN 时收进主区底部。
  const secondaryInShell = useMinWidth(SHELL_SECONDARY_MIN);
  const asideInShell = useMinWidth(KB_ASIDE_MIN);
  const [askOpen, setAskOpen] = useState(false);
  const spaces = useSpaces();
  const { space } = useKbSelection(spaces.data);
  const title = space?.name?.trim() || '知识库';
  // 右栏常显，或底部折叠栏展开时，问老己才算可见，顶栏再并排问答芯片。
  const askVisible = asideInShell || askOpen;
  const spaceNav = <SpaceNav />;
  const ask = <AskPanel />;
  return (
    <ComposerProvider>
      <AppShell
        showAccount={false}
        title={title}
        quotaKeys={askVisible ? ['organize_daily', 'qa_daily'] : ['organize_daily']}
        secondary={secondaryInShell ? spaceNav : undefined}
        aside={asideInShell ? ask : undefined}
      >
        <div className={`flex min-h-full flex-col gap-4 ${narrowPage}`}>
          {!secondaryInShell && (
            <NarrowFold title="空间与分类" testId="narrow-spaces">
              {spaceNav}
            </NarrowFold>
          )}
          {children}
          {!asideInShell && (
            <AskFold open={askOpen} onToggle={() => setAskOpen((value) => !value)}>
              {ask}
            </AskFold>
          )}
        </div>
      </AppShell>
      <EntryDrawer />
      <CreateSpaceDialog onCreated={(id) => router.push(kbHref(id))} />
    </ComposerProvider>
  );
}
