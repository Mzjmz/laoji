import { AchievementSoon } from '@/components/achievement/AchievementSoon';
import { NicknameForm } from '@/components/settings/NicknameForm';
import { AppShell } from '@/components/shell/AppShell';

/** 设置 · 账号。昵称表单在本页；外壳默认也会挂一份，给直接渲染 AppShell 的长度测试。 */
export default function SettingsAccountPage() {
  return (
    <AppShell showAccount={false}>
      <h1 className="mb-4 text-base text-ink">账号</h1>
      <NicknameForm />
      <AchievementSoon label="成就墙" className="mt-6" />
    </AppShell>
  );
}
