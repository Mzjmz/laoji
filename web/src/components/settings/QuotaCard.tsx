'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Skeleton } from '@/components/ui/Skeleton';
import { QUOTA_LABEL, useQuota, type Quota, type QuotaKey } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';

type QuotaItem = NonNullable<Quota['items']>[number];

/**
 * 六项用量按 GET /quota 的 key 显示剩余/上限，含 export_daily。
 * 卡上另放「导出」，链到数据导出页。
 */
export const QUOTA_CARD_KEYS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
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

/** 还没拿到 GET /quota 时只放骨架和 common.loading，不填 0 / 0。 */
function QuotaLoading() {
  return (
    <div data-testid="quota-skeleton" data-cell="S29" className="mt-4" aria-busy="true">
      <p data-copy-key="common.loading" className="text-sm text-fg-3">
        {t('common.loading')}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {QUOTA_CARD_KEYS.map((key) => (
          <Skeleton key={key} className="h-20" />
        ))}
      </div>
    </div>
  );
}

/** GET /quota 失败：附录 F common.load_failed，点重试再请求一次。 */
function QuotaLoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="alert"
      data-cell="S29"
      data-testid="quota-load-failed"
      className="mt-4 flex items-center gap-2"
    >
      <span data-copy-key="common.load_failed" className="text-sm text-fg-2">
        {t('common.load_failed')}
      </span>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

export type QuotaCardProps = {
  /** 传入时以这份数据为准，忽略响应里不一致的 remaining。 */
  items?: readonly QuotaItem[] | null;
};

/** 设置页今日额度。数据来自 useQuota（GET /quota），也可由 props 传入。 */
export function QuotaCard({ items }: QuotaCardProps) {
  const quota = useQuota();
  const controlled = items !== undefined;
  const loading = !controlled && quota.isPending;
  const failed = !controlled && quota.isError;
  const source = controlled ? items : quota.data?.items;
  const rows = loading || failed ? [] : rowsOf(source);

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
      {loading ? <QuotaLoading /> : null}
      {failed ? <QuotaLoadFailed onRetry={() => void quota.refetch()} /> : null}
      {loading || failed ? null : (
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
      )}
    </section>
  );
}
