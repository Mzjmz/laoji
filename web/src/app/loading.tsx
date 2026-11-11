import { EmptyState } from '@/components/ui/EmptyState';
import { t } from '@/lib/i18n';

/** 首屏加载：xj-think 配附录 F common.loading。 */
export default function Loading() {
  return (
    <div role="status" aria-live="polite">
      <EmptyState pose="think" copyKey="common.loading" title={t('common.loading')} />
    </div>
  );
}
