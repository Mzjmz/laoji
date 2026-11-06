'use client';

import { t } from '@/lib/i18n';
import { track } from '@/lib/track';

/**
 * AC-G-2：静态成就占位。只展示 prep.coming_soon，不请求成就接口，不含数字、等级或进度。
 * 附录 D：点击上报 achievement_placeholder_click。position 就是这块卡的标题，只有「知识园丁」和「成就墙」。
 */
export function AchievementSoon({
  label,
  className,
}: {
  label: '知识园丁' | '成就墙';
  className?: string;
}) {
  const cardClass = className
    ? `block w-full rounded-card border-0 bg-card p-4 text-left shadow-card ${className}`
    : 'block w-full rounded-card border-0 bg-card p-4 text-left shadow-card';
  return (
    <button
      type="button"
      aria-label={label}
      data-achievement=""
      className={cardClass}
      onClick={() => track('achievement_placeholder_click', { position: label })}
    >
      <span className="block text-sm text-ink">{label}</span>
      <p data-copy-key="prep.coming_soon" className="mt-1 text-xs text-fg-2">
        {t('prep.coming_soon')}
      </p>
    </button>
  );
}
