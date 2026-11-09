'use client';

import { RouteErrorFallback } from './_components/RouteErrorFallback';

/** 根布局自己抛错时替换整页。html 和 body 保持最小，文案与 error.tsx 相同。 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN">
      <body>
        <RouteErrorFallback error={error} reset={reset} />
      </body>
    </html>
  );
}
