/** S29 加载失败：重试入口。文案走 common.load_failed。 */
import { Button } from '@/components/ui/Button';
import { t } from '@/lib/i18n';

export function LoadFailed({ onRetry, testId }: { onRetry: () => void; testId?: string }) {
  return (
    <div role="alert" data-cell="S29" data-testid={testId} className="flex items-center gap-2 py-4">
      <span data-copy-key="common.load_failed" className="text-sm text-fg-2">
        {t('common.load_failed')}
      </span>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
