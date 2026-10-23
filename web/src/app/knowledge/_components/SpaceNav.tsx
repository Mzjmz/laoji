'use client';
/** P04 栏 2：空间列表（条目数、系统空间标记）+ 当前空间的分类（按 sort，含计数）。S29 骨架 / 失败重试。 */
import Link from 'next/link';
import { Skeleton } from '@/components/ui/Skeleton';
import { cn } from '@/lib/utils';
import { useCategories, useSpaces } from '@/lib/knowledge/queries';
import { LoadFailed } from './LoadFailed';
import { kbHref, useKbSelection } from './use-kb-selection';

const TYPE_LABEL = { role: '岗位空间', reading: '系统空间', custom: '自定义空间' } as const;

export function SpaceNav() {
  const spaces = useSpaces();
  const { spaceId, categoryId } = useKbSelection(spaces.data);
  const cats = useCategories(spaceId);
  return (
    <div className="flex flex-col gap-4 p-4" data-testid="space-nav">
      <div>
        <h2 className="mb-2 text-xs text-fg-3">空间</h2>
        {spaces.isPending ? (
          <div data-testid="spaces-skeleton" className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : spaces.isError ? (
          <LoadFailed testId="spaces-failed" onRetry={() => void spaces.refetch()} />
        ) : (
          <ul className="flex flex-col gap-1">
            {spaces.data.map((s) => (
              <li key={s.id}>
                <Link
                  href={kbHref(s.id)}
                  data-testid="space-item"
                  aria-current={s.id === spaceId ? 'true' : undefined}
                  className={cn(
                    'flex items-center justify-between rounded px-4 py-2 text-sm text-ink',
                    s.id === spaceId && 'bg-primary-soft text-primary-deep',
                  )}
                >
                  <span className="flex flex-col">
                    <span>{s.name}</span>
                    <span className="text-xs text-fg-3">
                      {s.is_system || s.type === 'reading'
                        ? '系统空间'
                        : TYPE_LABEL[s.type ?? 'custom']}
                    </span>
                  </span>
                  <span className="text-xs text-fg-3">{s.entry_count ?? 0}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {spaceId && (
        <div>
          <h2 className="mb-2 text-xs text-fg-3">分类</h2>
          {cats.isPending ? (
            <div data-testid="categories-skeleton" className="flex flex-col gap-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-8" />
              ))}
            </div>
          ) : cats.isError ? (
            <LoadFailed testId="categories-failed" onRetry={() => void cats.refetch()} />
          ) : (
            <ul className="flex flex-col gap-1">
              {cats.data.map((c) => (
                <li key={c.id}>
                  <Link
                    href={kbHref(spaceId, c.id)}
                    data-testid="category-item"
                    aria-current={c.id === categoryId ? 'true' : undefined}
                    className={cn(
                      'flex items-center justify-between rounded px-4 py-2 text-sm text-ink',
                      c.id === categoryId && 'bg-primary-soft text-primary-deep',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="h-2 w-2 rounded-full bg-primary" />
                      {c.name}
                    </span>
                    <span className="text-xs text-fg-3">{c.entry_count ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
