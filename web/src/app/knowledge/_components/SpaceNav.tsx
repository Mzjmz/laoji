'use client';
/** P04 栏 2：空间列表（条目数、系统空间标记）+ 当前空间的分类（按 sort，含计数）。S29 骨架 / 失败重试。 */
import Link from 'next/link';
import { useState } from 'react';
import { AchievementSoon } from '@/components/achievement/AchievementSoon';
import { Button } from '@/components/ui/Button';
import { ErrorText } from '@/components/ui/ErrorText';
import { Skeleton } from '@/components/ui/Skeleton';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useCategories, useSpaces } from '@/lib/knowledge/queries';
import { LoadFailed } from './LoadFailed';
import { NewCategory, RenameCategory, useDeleteCategory } from './CategoryActions';
import { CategoryContextMenu } from './CategoryContextMenu';
import { useComposer } from './composer';
import { iconTarget, touchTarget } from '@/lib/responsive';
import { DeleteSpace, RenameSpace, useCategoryDrag } from './SpaceActions';
import { CATEGORY_LIMIT, SPACE_LIMIT } from './limits';
import { kbHref, useKbSelection } from './use-kb-selection';

const TYPE_LABEL = { role: '岗位空间', reading: '系统空间', custom: '自定义空间' } as const;

export function SpaceNav() {
  const spaces = useSpaces();
  const { spaceId, categoryId } = useKbSelection(spaces.data);
  const cats = useCategories(spaceId);
  const composer = useComposer();
  const [renaming, setRenaming] = useState<string | null>(null);
  const del = useDeleteCategory(cats.data ?? []);
  const drag = useCategoryDrag(spaceId ?? '', cats.data ?? []);
  const current = spaces.data?.find((s) => s.id === spaceId);
  const full = (spaces.data?.length ?? 0) >= SPACE_LIMIT;
  const catFull = (cats.data?.length ?? 0) >= CATEGORY_LIMIT;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4 overflow-x-hidden p-4"
      data-testid="space-nav"
    >
      <div>
        <h2 className="mb-2 text-xs text-fg-3">空间</h2>
        {spaces.isPending ? (
          <>
            <div data-testid="spaces-skeleton" aria-busy="true" className="flex flex-col gap-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10" />
              ))}
            </div>
            <span className="sr-only" role="status">
              {t('common.loading')}
            </span>
          </>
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
                    'flex min-h-11 min-w-0 items-center justify-between gap-2 break-words rounded px-4 py-2 text-sm text-ink',
                    s.id === spaceId && 'bg-primary-soft text-primary-deep',
                  )}
                >
                  <span className="min-w-0 break-words">
                    {`${s.name} · ${
                      s.is_system || s.type === 'reading'
                        ? '系统空间'
                        : TYPE_LABEL[s.type ?? 'custom']
                    }`}
                  </span>
                  <span className="text-xs text-fg-3">{s.entry_count ?? 0}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {spaces.data && (
          <div className="mt-2 flex flex-col gap-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="nav-create-space"
              className={touchTarget}
              disabled={full}
              onClick={() => composer.setCreateSpaceOpen(true)}
            >
              新建空间
            </Button>
            {full && <ErrorText data-cell="S12" copyKey="space.limit" />}
            {current && <RenameSpace key={`rename-${current.id}`} space={current} />}
            {current && <DeleteSpace key={current.id} space={current} />}
          </div>
        )}
      </div>
      {spaceId && (
        <div>
          <h2 className="mb-2 text-xs text-fg-3">分类</h2>
          {cats.isPending ? (
            <>
              <div
                data-testid="categories-skeleton"
                aria-busy="true"
                className="flex flex-col gap-2"
              >
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-8" />
                ))}
              </div>
              <span className="sr-only" role="status">
                {t('common.loading')}
              </span>
            </>
          ) : cats.isError ? (
            <LoadFailed testId="categories-failed" onRetry={() => void cats.refetch()} />
          ) : (
            <ul className="flex flex-col gap-1">
              {cats.data.map((c) => (
                <li key={c.id} data-testid="category-row" {...drag.itemProps(c.id!)}>
                  {renaming === c.id ? (
                    <RenameCategory cat={c} onDone={() => setRenaming(null)} />
                  ) : (
                    <CategoryContextMenu
                      onRename={() => setRenaming(c.id!)}
                      onDelete={() => del.start(c)}
                    >
                      <div className="flex min-w-0 items-center gap-1">
                        <Link
                          href={kbHref(spaceId, c.id)}
                          data-testid="category-item"
                          aria-current={c.id === categoryId ? 'true' : undefined}
                          className={cn(
                            'flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 break-words rounded px-4 py-2 text-sm text-ink',
                            c.id === categoryId && 'bg-primary-soft text-primary-deep',
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden
                              className="h-2 w-2 shrink-0 rounded-full bg-primary"
                            />
                            <span className="break-words">{c.name}</span>
                          </span>
                          <span className="text-xs text-fg-3">{c.entry_count ?? 0}</span>
                        </Link>
                        <button
                          type="button"
                          aria-label={`重命名 ${c.name}`}
                          className={`${iconTarget} text-xs text-fg-3`}
                          onClick={() => setRenaming(c.id!)}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          aria-label={`删除 ${c.name}`}
                          className={`${iconTarget} text-xs text-fg-3`}
                          onClick={() => del.start(c)}
                        >
                          ✕
                        </button>
                      </div>
                    </CategoryContextMenu>
                  )}
                </li>
              ))}
            </ul>
          )}
          {drag.err}
          {del.err}
          {del.dialog}
          <NewCategory spaceId={spaceId} full={catFull} />
        </div>
      )}
      {/* P04 左下。P05 / P06 / P08 与 P04 共用这个外壳，页面上只保留一张知识园丁。 */}
      <AchievementSoon label="知识园丁" />
    </div>
  );
}
