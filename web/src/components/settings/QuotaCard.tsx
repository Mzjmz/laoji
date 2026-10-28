'use client';

import Link from 'next/link';
import { ErrorText } from '@/components/ui/ErrorText';
import { QUOTA_LABEL, useQuota, type Quota, type QuotaKey } from '@/lib/api/hooks';

type QuotaItem = NonNullable<Quota['items']>[number];

/**
 * 五项用量按 GET /quota 的 key 显示剩余/上限。
 * export_daily 不进这五行。F14 已交付，卡上另放「导出」，链到数据导出页。
 */
export const QUOTA_CARD_KEYS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
] as const satisfies readonly QuotaKey[];

/** 剩余 = 上限 −（已结算 + 预留）。与受理判定、openapi remaining 同一公式。 */
export function quotaRemaining(limit = 0, used = 0, reserved = 0): number {
  return Math.max(0, limit - (used + reserved));
}

type Row = {
  key: (typeof QUOTA_CARD_KEYS)[number];
  limit: number;
  used: number;
  reserved: number;
  remaining: number;
  warn80: boolean;
};

function rowsOf(items: readonly QuotaItem[] | null | undefined): Row[] {
  const byKey = new Map<string, QuotaItem>();
  for (const item of items ?? []) {
    if (item.key) byKey.set(item.key, item);
  }
  return QUOTA_CARD_KEYS.flatMap((key) => {
    const item = byKey.get(key);
    if (!item) return [];
    const limit = item.limit ?? 0;
    const used = item.used ?? 0;
    const reserved = item.reserved ?? 0;
    return [
      {
        key,
        limit,
        used,
        reserved,
        remaining: quotaRemaining(limit, used, reserved),
        warn80: item.warn80 === true,
      },
    ];
  });
}

export type QuotaCardProps = {
  /** 传入时以这份数据为准，忽略响应里不一致的 remaining。 */
  items?: readonly QuotaItem[] | null;
};

/** 设置页今日额度。数据来自 useQuota（GET /quota），也可由 props 传入。 */
export function QuotaCard({ items }: QuotaCardProps) {
  const quota = useQuota();
  const source = items === undefined ? quota.data?.items : items;
  const ready = items !== undefined || quota.isSuccess;
  const rows = ready ? rowsOf(source) : [];

  return (
    <section aria-label="今日剩余额度" className="mt-6 rounded bg-card p-6 shadow-card">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-base text-ink">今日剩余额度</h2>
        <div className="flex items-baseline gap-4">
          <Link href="/settings/export" className="text-sm text-primary-deep">
            {QUOTA_LABEL.export_daily}
          </Link>
          <p className="text-xs text-fg-3" data-testid="quota-reset">
            每天 0 点（北京时间）重置
          </p>
        </div>
      </div>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
        {rows.map((row) => {
          const label = QUOTA_LABEL[row.key];
          return (
            <li
              key={row.key}
              data-quota-row={row.key}
              data-remaining={row.remaining}
              data-limit={row.limit}
              data-used={row.used}
              data-reserved={row.reserved}
              className="rounded bg-muted p-3"
            >
              <p className="text-xs text-fg-2">{label}</p>
              <p className="text-base text-ink">
                {row.remaining} / {row.limit} 剩余
              </p>
              <p className="text-xs text-fg-3">已用 {row.used}</p>
              <p className="text-xs text-fg-3">预留 {row.reserved}</p>
              {row.remaining === 0 ? (
                <ErrorText copyKey="quota.exhausted" vars={{ 功能: label }} />
              ) : row.warn80 ? (
                <ErrorText copyKey="quota.warn80" vars={{ 功能: label, n: row.remaining }} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
