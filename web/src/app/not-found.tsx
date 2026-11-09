'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { t } from '@/lib/i18n';

/** 未知地址与 notFound()：xj-notfound 配附录 F common.not_found，回首页。 */
export default function NotFound() {
  return (
    <EmptyState
      pose="notfound"
      copyKey="common.not_found"
      title={t('common.not_found')}
      action={
        <Button asChild>
          <Link href="/">回首页</Link>
        </Button>
      }
    />
  );
}
