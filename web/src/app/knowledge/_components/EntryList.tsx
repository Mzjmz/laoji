'use client';
/** P04 主区：条目列表（标题、excerpt 摘要、难度、标签、来源、日期；20 条一页 cursor 分页）。S4 / S5 / S29。 */
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { t } from '@/lib/i18n';
import type { Entry } from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL, mmdd, SOURCE_LABEL } from '@/lib/knowledge/labels';
import { useCategories, useEntries, useSpaces } from '@/lib/knowledge/queries';
import { LoadFailed } from './LoadFailed';
import { useComposer } from './composer';
import { OrganizeCompare } from './OrganizeCompare';
import { cn } from '@/lib/utils';
import { narrowPage, touchTarget } from '@/lib/responsive';
import { EntryFilters, INITIAL_ENTRY_FILTERS } from './EntryFilters';
import { useKbSelection } from './use-kb-selection';

function embeddingCopyKey(status?: Entry['embedding_status']) {
  if (status === 'pending') return 'entry.embedding_pending' as const;
  if (status === 'failed') return 'entry.embedding_failed' as const;
  return null;
}

function ListSkeleton() {
  return (
    <div data-testid="entries-skeleton" data-cell="S29" className="flex flex-col gap-4">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-24" />
      ))}
    </div>
  );
}

export function EntryList() {
  const spaces = useSpaces();
  const { space, spaceId, categoryId } = useKbSelection(spaces.data);
  const cats = useCategories(spaceId);
  const cat = cats.data?.find((c) => c.id === categoryId);
  const [filters, setFilters] = useState(INITIAL_ENTRY_FILTERS);
  // difficulty / sort 进入 query key，变更后从第 1 页重取（不带上一次的 cursor）。
  const entries = useEntries({
    space_id: spaceId,
    category_id: categoryId,
    difficulty: filters.difficulty,
    sort: filters.sort,
  });
  const composer = useComposer();

  if (composer.session) return <OrganizeCompare />;

  if (spaces.isPending) return <ListSkeleton />;
  if (spaces.isError) return <LoadFailed onRetry={() => void spaces.refetch()} />;
  if (!space)
    return (
      <div data-cell="S4">
        <EmptyState
          title={t('space.empty')}
          copyKey="space.empty"
          action={
            <Button
              type="button"
              data-testid="create-space"
              onClick={() => composer.setCreateSpaceOpen(true)}
            >
              新建空间
            </Button>
          }
        />
      </div>
    );

  const items = entries.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section data-page="P04" className={`flex flex-col gap-4 ${narrowPage}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <nav
          aria-label="当前位置"
          data-testid="kb-crumb"
          className="min-w-0 break-words text-xs text-fg-3"
        >
          {cat ? (
            <>
              {space.name}
              <span> / {cat.name}</span>
            </>
          ) : (
            space.name
          )}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" className={touchTarget}>
            <Link href="/knowledge/search" data-testid="to-search">
              搜索
            </Link>
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="open-drawer"
            className={touchTarget}
            onClick={() => composer.openDrawer()}
          >
            录入
          </Button>
        </div>
      </header>
      <EntryFilters value={filters} onChange={setFilters} />
      {entries.isPending ? (
        <ListSkeleton />
      ) : entries.isError ? (
        <LoadFailed testId="entries-failed" onRetry={() => void entries.refetch()} />
      ) : items.length === 0 ? (
        <div data-cell="S5">
          <EmptyState
            title={cat ? t('category.empty', { 分类名: cat.name ?? '' }) : t('category.empty_all')}
            copyKey={cat ? 'category.empty' : 'category.empty_all'}
            action={
              <Button type="button" data-testid="first-entry" onClick={() => composer.openDrawer()}>
                录入第一条
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-4" data-testid="entry-list">
            {items.map((e) => {
              const embeddingKey = embeddingCopyKey(e.embedding_status);
              return (
                <li
                  key={e.id}
                  data-testid="entry-card"
                  className="rounded-card bg-card p-4 shadow-card"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Link
                      href={`/knowledge/entries/${e.id}`}
                      className={cn(
                        'inline-flex max-w-full min-h-11 min-w-11 items-center break-words text-sm text-ink',
                      )}
                    >
                      {e.title}
                    </Link>
                    {e.difficulty && (
                      <span className="rounded-full bg-muted px-2 text-xs text-fg-2">
                        {DIFFICULTY_LABEL[e.difficulty]}
                      </span>
                    )}
                    {e.status === 'draft' && <span className="text-xs text-fg-3">（草稿）</span>}
                  </div>
                  {e.excerpt && (
                    <p data-testid="entry-excerpt" className="mt-2 line-clamp-2 text-xs text-fg-2">
                      {e.excerpt}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-3">
                    {embeddingKey && (
                      <span data-cell="S11" data-testid="index-hint" data-copy-key={embeddingKey}>
                        {t(embeddingKey)}
                      </span>
                    )}
                    {e.tags?.map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                    <span className="min-w-0 break-words sm:ml-auto">
                      {e.source_type ? SOURCE_LABEL[e.source_type] : ''} · {mmdd(e.updated_at)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          {entries.hasNextPage && (
            <Button
              type="button"
              variant="secondary"
              data-testid="load-more"
              disabled={entries.isFetchingNextPage}
              onClick={() => void entries.fetchNextPage()}
            >
              {entries.isFetchingNextPage ? (
                <span data-copy-key="common.loading">{t('common.loading')}</span>
              ) : (
                <span data-copy-key="common.load_more">{t('common.load_more')}</span>
              )}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
