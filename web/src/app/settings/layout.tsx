import type { ReactNode } from 'react';
import { SettingsNav } from '@/components/settings/SettingsNav';
import { AppShell } from '@/components/shell/AppShell';

/** 账号、协议、关于共用这一层外壳。账号页自己放昵称表单，所以关掉外壳上的那一份。 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell showAccount={false} title="设置">
      <div className="mx-auto flex w-full flex-col gap-6 lg:flex-row lg:items-start lg:justify-center">
        <SettingsNav />
        <div className="mx-auto w-full min-w-0 max-w-[var(--chat-col)] rounded-card bg-card p-6 shadow-card lg:mx-0 lg:w-[var(--chat-col)]">
          {children}
        </div>
      </div>
    </AppShell>
  );
}
