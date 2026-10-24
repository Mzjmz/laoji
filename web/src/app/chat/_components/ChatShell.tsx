'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { createConversation } from '@/lib/chat/api';
import { ConvList } from './ConvList';

export function ChatShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();
  const create = async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await qc.invalidateQueries({ queryKey: ['conversations', 'chat'] });
    router.push(`/chat?c=${c.id}`);
  };
  return (
    <AppShell
      secondary={<ConvList type="chat" createLabel="+ 新建对话" onCreate={() => void create()} />}
      topRight={<QuotaBadge quotaKey="qa_daily" />}
    >
      {children}
    </AppShell>
  );
}
