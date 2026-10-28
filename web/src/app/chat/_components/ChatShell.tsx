'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { createConversation } from '@/lib/chat/api';
import { NarrowFold, SHELL_SECONDARY_MIN, narrowPage, useMinWidth } from '@/lib/responsive';
import { ConvList } from './ConvList';

export function ChatShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  const create = async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await qc.invalidateQueries({ queryKey: ['conversations', 'chat'] });
    router.push(`/chat?c=${c.id}`);
  };
  const inShell = useMinWidth(SHELL_SECONDARY_MIN);
  const list = <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => void create()} />;
  return (
    <AppShell
      showAccount={false}
      secondary={inShell ? list : undefined}
      topRight={
        <div data-testid="chat-topbar" className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          <QuotaBadge
            quotaKey="qa_daily"
            className="min-w-0 max-w-full flex-wrap whitespace-normal break-words"
          />
        </div>
      }
    >
      <div className={`flex flex-col gap-4 ${narrowPage}`}>
        {!inShell && (
          <NarrowFold title="会话" testId="narrow-conv" variant="drawer">
            {list}
          </NarrowFold>
        )}
        {children}
      </div>
    </AppShell>
  );
}
