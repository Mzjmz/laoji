'use client';
/** P05 详解。详情和编辑预览共用公共 Markdown，不另写渲染。 */
import { Markdown } from '@/components/ui/Markdown';
import { cn } from '@/lib/utils';

export function EntryBody({
  source,
  testId = 'detail-content',
  className,
}: {
  source?: string | null;
  testId?: string;
  className?: string;
}) {
  return (
    <div data-testid={testId} className={cn('min-w-0 break-words', className)}>
      <Markdown source={source ?? ''} />
    </div>
  );
}
