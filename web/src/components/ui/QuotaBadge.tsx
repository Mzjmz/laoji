'use client';
import { QUOTA_LABEL, useQuota, type QuotaKey } from '@/lib/api/hooks';
import { cn } from '@/lib/utils';
/** 今日剩余次数徽标（remaining = limit −（used + reserved），服务端口径）。 */
export function QuotaBadge({ quotaKey, className }: { quotaKey: QuotaKey; className?: string }) {
  const { item } = useQuota();
  const it = item(quotaKey);
  if (!it) return null;
  return (
    <span
      data-quota={quotaKey}
      className={cn(
        'inline-flex items-center rounded-pill px-2 text-xs shadow-emboss-chip',
        it.remaining === 0
          ? 'bg-pink-soft text-pink-deep'
          : it.warn80
            ? 'bg-orange-soft text-orange-deep'
            : 'bg-primary-soft text-primary-deep',
        className,
      )}
    >
      {QUOTA_LABEL[quotaKey]} 今日剩余 {it.remaining}/{it.limit}
    </span>
  );
}
