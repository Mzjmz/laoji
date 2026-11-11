import type { ReactNode } from 'react';
import { SettingsNav } from '@/components/settings/SettingsNav';
import { AppShell } from '@/components/shell/AppShell';

/** 账号、协议、关于共用这一层外壳。账号页自己放昵称表单，所以关掉外壳上的那一份。 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell showAccount={false} title="设置">
      <div
        className="mx-auto flex w-full flex-col gap-4 lg:flex-row"
        style={{ maxWidth: 'var(--chat-col)' }}
      >
        <SettingsNav />
        <div className="min-w-0 flex-1 rounded-card bg-card p-6 shadow-card">{children}</div>
      </div>
    </AppShell>
  );
}
