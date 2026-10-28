'use client';
/** P05 详情（P05-entry-detail）：面包屑、标题、问题、要点、详解；右侧所属 / 难度 / 标签 / 来源；S11 索引提示。 */
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { Entry } from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL, mmdd, SOURCE_LABEL } from '@/lib/knowledge/labels';
import { useCategories, useEntry, useSpaces } from '@/lib/knowledge/queries';
import { narrowPage, touchTarget } from '@/lib/responsive';
import { kbHref } from '../../_components/use-kb-selection';
import { LoadFailed } from '../../_components/LoadFailed';
import { EntryOrganizeAction } from './EntryOrganizeAction';
import { EntryDeleteButton } from './EntryDeleteButton';

function embeddingCopyKey(status?: Entry['embedding_status']) {
  if (status === 'pending') return 'entry.embedding_pending' as const;
  if (status === 'failed') return 'entry.embedding_failed' as const;
  return null;
}

export function EntryDetail({ entryId }: { entryId: string }) {
  const entry = useEntry(entryId);
  const spaces = useSpaces();
  const cats = useCategories(entry.data?.space_id);
  if (entry.isPending) return <Skeleton className="h-64" />;
  if (entry.isError)
    return entry.error instanceof ApiError && entry.error.status === 404 ? (
      <EmptyState title={t('common.not_found')} />
    ) : (
      <LoadFailed onRetry={() => void entry.refetch()} />
    );
  const e = entry.data;
  const space = spaces.data?.find((s) => s.id === e.space_id);
  const cat = cats.data?.find((c) => c.id === e.category_id);
  const embeddingKey = embeddingCopyKey(e.embedding_status);
  return (
    <article data-page="P05-detail" className={`flex flex-col gap-4 lg:flex-row ${narrowPage}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <nav
          aria-label="面包屑"
          className="flex min-w-0 flex-wrap gap-2 break-words text-xs text-fg-3"
        >
          <Link href={kbHref(e.space_id)}>{space?.name ?? '知识库'}</Link>
          {cat && (
            <>
              <span>/</span>
              <Link href={kbHref(e.space_id, cat.id)}>{cat.name}</Link>
            </>
          )}
        </nav>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 data-testid="detail-title" className="min-w-0 break-words text-base text-ink">
            {e.title}
            {e.status === 'draft' && <span className="text-fg-3">（草稿）</span>}
          </h1>
          <Button asChild variant="secondary" size="sm" className={touchTarget}>
            <Link href={`/knowledge/entries/${entryId}/edit`} data-testid="edit">
              编辑
            </Link>
          </Button>
        </header>
        {e.question && (
          <section>
            <h2 className="text-xs text-fg-3">问题</h2>
            <p className="break-words text-sm text-ink">{e.question}</p>
          </section>
        )}
        {!!e.key_points?.length && (
          <section>
            <h2 className="text-xs text-fg-3">要点</h2>
            <ol className="list-decimal break-words pl-4 text-sm text-ink">
              {e.key_points.map((k, i) => (
                <li key={i}>{k}</li>
              ))}
            </ol>
          </section>
        )}
        <section>
          <h2 className="text-xs text-fg-3">详解</h2>
          {/* TODO(FE-A): Markdown 渲染组件；先按纯文本保留换行 */}
          <div
            data-testid="detail-content"
            className="whitespace-pre-wrap break-words text-sm text-ink"
          >
            {e.content_md}
          </div>
        </section>
      </div>
      <aside className="flex w-full min-w-0 flex-col gap-2 break-words rounded-card bg-card p-4 text-xs text-fg-2 shadow-card lg:w-64">
        <div>所属：{[space?.name, cat?.name].filter(Boolean).join(' / ')}</div>
        <div>难度：{e.difficulty ? DIFFICULTY_LABEL[e.difficulty] : '未设置'}</div>
        <div>标签：{e.tags?.length ? e.tags.map((x) => `#${x}`).join(' ') : '无'}</div>
        <div>
          来源：{e.source_type ? SOURCE_LABEL[e.source_type] : ''} · {mmdd(e.created_at)}
        </div>
        {embeddingKey && (
          <div
            data-cell="S11"
            data-testid="index-hint"
            data-copy-key={embeddingKey}
            className="text-fg-3"
          >
            {t(embeddingKey)}
          </div>
        )}
        <EntryDeleteButton entryId={entryId} title={e.title ?? ''} />
        {/* TODO(FE-3 P06 块): 「AI 整理此条目」+ 剩余次数、删除条目 */}
        <EntryOrganizeAction entryId={entryId} />
      </aside>
    </article>
  );
}
