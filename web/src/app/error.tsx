'use client';

import { RouteErrorFallback } from './_components/RouteErrorFallback';

/** 页面渲染抛错：附录 F common.error，重试调用 reset()。 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteErrorFallback error={error} reset={reset} />;
}
