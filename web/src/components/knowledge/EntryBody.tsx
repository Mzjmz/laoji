'use client';
/** P05 详解。详情和编辑预览共用公共 Markdown，不另写渲染。正文随 Markdown 包一起出现。 */
import dynamic from 'next/dynamic';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';

function MarkdownLoading() {
  return (
    <p data-copy-key="common.loading" role="status" className="text-sm text-fg-3">
      {t('common.loading')}
    </p>
  );
}

const MarkdownBody = dynamic<{ source: string; testId: string; className?: string }>(
  () =>
    import('@/components/ui/Markdown').then(({ Markdown }) => {
      function Body({
        source,
        testId,
        className,
      }: {
        source: string;
        testId: string;
        className?: string;
      }) {
        return (
          <div data-testid={testId} className={cn('min-w-0 break-words', className)}>
            <Markdown source={source} />
          </div>
        );
      }
      return Body;
    }),
  { ssr: false, loading: MarkdownLoading },
);

export function EntryBody({
  source,
  testId = 'detail-content',
  className,
}: {
  source?: string | null;
  testId?: string;
  className?: string;
}) {
  return <MarkdownBody source={source ?? ''} testId={testId} className={className} />;
}
