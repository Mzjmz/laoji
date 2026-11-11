'use client';
/** 详情区三种状态：加载（common.loading + 骨架）、404（S39）、其他错误（LoadFailed）。 */
import Link from 'next/link';
import { LoadFailed } from '@/app/knowledge/_components/LoadFailed';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';

export type DetailPhase = 'ready' | 'pending' | 'missing' | 'failed';

export function isDetailMissing(error: unknown) {
  return error instanceof ApiError && error.status === 404;
}

/** 没有 id 时不算详情加载。有 id 时 pending / 404 / 其他错误分开。 */
export function detailPhase(
  id: string,
  query: { isPending: boolean; isError: boolean; error: unknown },
): DetailPhase {
  if (!id) return 'ready';
  if (query.isPending) return 'pending';
  if (!query.isError) return 'ready';
  return isDetailMissing(query.error) ? 'missing' : 'failed';
}

export function DetailPending({ testId = 'detail-pending' }: { testId?: string }) {
  return (
    <div data-testid={testId} data-cell="S29" aria-busy="true" className="flex flex-col gap-3 py-4">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-24" />
      <p data-copy-key="common.loading" aria-live="polite" className="text-sm text-fg-3">
        {t('common.loading')}
      </p>
    </div>
  );
}

export function DetailMissing({ href, onBack }: { href?: string; onBack?: () => void }) {
  const action = href ? (
    <Button asChild variant="secondary" size="sm">
      <Link href={href} data-testid="detail-back">
        返回列表
      </Link>
    </Button>
  ) : (
    <Button type="button" variant="secondary" size="sm" data-testid="detail-back" onClick={onBack}>
      返回列表
    </Button>
  );
  return (
    <div data-cell="S39" data-testid="detail-missing">
      <EmptyState
        pose="notfound"
        copyKey="common.not_found"
        title={t('common.not_found')}
        action={action}
      />
    </div>
  );
}

export function DetailGate({
  phase,
  onRetry,
  href,
  onBack,
  pendingId,
  failedId,
}: {
  phase: Exclude<DetailPhase, 'ready'>;
  onRetry: () => void;
  href?: string;
  onBack?: () => void;
  pendingId?: string;
  failedId?: string;
}) {
  if (phase === 'pending') return <DetailPending testId={pendingId} />;
  if (phase === 'missing') return <DetailMissing href={href} onBack={onBack} />;
  return <LoadFailed onRetry={onRetry} testId={failedId} />;
}
