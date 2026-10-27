import { AchievementSoon } from '@/components/achievement/AchievementSoon';
import { AvatarForm } from '@/components/settings/AvatarForm';
import { LogoutButton } from '@/components/settings/LogoutButton';
import { NicknameForm } from '@/components/settings/NicknameForm';
import { QuotaCard } from '@/components/settings/QuotaCard';
import { t } from '@/lib/i18n';

/** 设置 · 账号。外壳在 settings/layout，本页只放内容，不再套一层 AppShell。 */
export default function SettingsAccountPage() {
  return (
    <>
      <h1 className="mb-4 text-base text-ink">账号</h1>
      <NicknameForm />
      <AvatarForm />
      <QuotaCard />
      <AchievementSoon label="成就墙" className="mt-6" />
      <LogoutButton />
      <section className="mt-6 max-w-md" aria-label="注销账号">
        <p data-copy-key="profile.delete_by_email" className="text-sm text-fg-2">
          {t('profile.delete_by_email')}
        </p>
      </section>
    </>
  );
}
