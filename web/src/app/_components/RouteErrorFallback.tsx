'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { t } from '@/lib/i18n';

/** 路由错误兜底：只显示附录 F common.error。不渲染 error.message，console 只打 digest。 */
export function RouteErrorFallback({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (error.digest) console.error(error.digest);
  }, [error]);
  return (
    <div className="flex flex-col items-center gap-4 py-16 text-center">
      <p className="text-sm text-fg-2" role="alert" data-copy-key="common.error">
        {t('common.error')}
      </p>
      <Button type="button" onClick={() => reset()}>
        重试
      </Button>
    </div>
  );
}
