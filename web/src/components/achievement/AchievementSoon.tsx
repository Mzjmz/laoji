import { t } from '@/lib/i18n';

/** AC-G-2：静态成就占位。只展示 prep.coming_soon，不请求成就接口，不含数字、等级或进度。 */
export function AchievementSoon({
  label,
  className,
}: {
  label: '知识园丁' | '成就墙';
  className?: string;
}) {
  return (
    <section
      aria-label={label}
      data-achievement=""
      className={
        className
          ? `rounded-card bg-card p-4 shadow-card ${className}`
          : 'rounded-card bg-card p-4 shadow-card'
      }
    >
      <h2 className="text-sm text-ink">{label}</h2>
      <p data-copy-key="prep.coming_soon" className="mt-1 text-xs text-fg-2">
        {t('prep.coming_soon')}
      </p>
    </section>
  );
}
