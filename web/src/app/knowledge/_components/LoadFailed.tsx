/** S29 加载失败：重试入口。TODO(FE-A): 对照表有 common.load_failed / common.loading，COPY 里还没有，进表后改用 ErrorText */
import { Button } from '@/components/ui/Button';

export function LoadFailed({ onRetry, testId }: { onRetry: () => void; testId?: string }) {
  return (
    <div role="alert" data-cell="S29" data-testid={testId} className="flex items-center gap-2 py-4">
      <span className="text-sm text-fg-2">没加载出来，点一下重试</span>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
