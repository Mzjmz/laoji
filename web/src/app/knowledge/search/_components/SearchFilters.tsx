'use client';
/** P07 左栏筛选：难度（初级 / 中级 / 高级，未选 = any）、排序（相关度 / 最近更新）。 */
import type { KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import type { Difficulty } from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL } from '@/lib/knowledge/labels';
import type { SearchParams } from '@/lib/knowledge/search-query';
import { touchTarget } from '@/lib/responsive';

const DIFFICULTIES: Difficulty[] = ['junior', 'mid', 'senior'];

export type SearchSort = NonNullable<SearchParams['sort']>;

/** difficulty 缺省表示 any，请求体不带该字段。 */
export type SearchFilterValue = {
  difficulty?: Difficulty;
  sort: SearchSort;
};

export const INITIAL_SEARCH_FILTERS: SearchFilterValue = { sort: 'relevance' };

const SORTS: { value: SearchSort; label: string }[] = [
  { value: 'relevance', label: '相关度' },
  { value: 'updated', label: '最近更新' },
];

/** 方向键在本组按钮间移动焦点。排序是单选，移动时一并换上那一项。 */
function arrowDelta(key: string): number {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 1;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return -1;
  return 0;
}

function focusOffset(current: HTMLButtonElement, delta: number) {
  const buttons = current.parentElement?.querySelectorAll('button');
  if (!buttons || buttons.length === 0) return;
  const list = [...buttons];
  const index = list.indexOf(current);
  if (index < 0) return;
  list[(index + delta + list.length) % list.length]?.focus();
}

/** 写入检索参数。any 省略 difficulty；sort 始终带上（默认 relevance）。 */
export function mergeSearchFilters(
  base: Pick<SearchParams, 'query' | 'mode' | 'space_ids'>,
  filters: SearchFilterValue,
): SearchParams {
  const next: SearchParams = {
    query: base.query,
    mode: base.mode,
    space_ids: base.space_ids,
    sort: filters.sort,
  };
  if (filters.difficulty) next.difficulty = filters.difficulty;
  return next;
}

export function SearchFilters({
  filters,
  setFilters,
  params,
  setParams,
}: {
  filters: SearchFilterValue;
  setFilters: (next: SearchFilterValue) => void;
  params: SearchParams | null;
  setParams: (next: SearchParams | null) => void;
}) {
  const apply = (next: SearchFilterValue) => {
    setFilters(next);
    if (!params?.query.trim()) return;
    setParams(
      mergeSearchFilters(
        { query: params.query, mode: params.mode, space_ids: params.space_ids },
        next,
      ),
    );
  };

  const onDifficultyKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = arrowDelta(event.key);
    const target = event.target;
    if (!delta || !(target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    focusOffset(target, delta);
  };

  const onSortKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = arrowDelta(event.key);
    const target = event.target;
    if (!delta || !(target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    const buttons = [...(event.currentTarget.querySelectorAll('button') ?? [])];
    const index = buttons.indexOf(target);
    if (index < 0) return;
    const next = SORTS[(index + delta + SORTS.length) % SORTS.length];
    focusOffset(target, delta);
    if (next && next.value !== filters.sort) apply({ ...filters, sort: next.value });
  };

  return (
    <aside
      data-testid="search-filters"
      data-difficulty={filters.difficulty ?? 'any'}
      data-sort={filters.sort}
      aria-label="筛选"
      className="flex w-full min-w-0 flex-col gap-3"
    >
      <p className="text-sm text-ink">筛选</p>
      <div className="flex min-w-0 flex-col gap-2">
        <span id="search-difficulty-label" className="text-xs text-fg-2">
          难度
        </span>
        <div
          role="group"
          aria-labelledby="search-difficulty-label"
          className="flex flex-wrap gap-2"
          onKeyDown={onDifficultyKeyDown}
        >
          {DIFFICULTIES.map((d) => (
            <Button
              key={d}
              type="button"
              size="sm"
              variant={filters.difficulty === d ? 'primary' : 'secondary'}
              className={`${touchTarget} max-w-full`}
              aria-pressed={filters.difficulty === d}
              data-testid={`search-difficulty-${d}`}
              onClick={() =>
                apply({ ...filters, difficulty: filters.difficulty === d ? undefined : d })
              }
            >
              {DIFFICULTY_LABEL[d]}
            </Button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span id="search-sort-label" className="text-xs text-fg-2">
          排序
        </span>
        <div
          role="group"
          aria-labelledby="search-sort-label"
          className="flex flex-wrap gap-2"
          onKeyDown={onSortKeyDown}
        >
          {SORTS.map((s) => (
            <Button
              key={s.value}
              type="button"
              size="sm"
              variant={filters.sort === s.value ? 'primary' : 'secondary'}
              className={`${touchTarget} max-w-full`}
              aria-pressed={filters.sort === s.value}
              data-testid={`search-sort-${s.value}`}
              onClick={() => {
                if (filters.sort === s.value) return;
                apply({ ...filters, sort: s.value });
              }}
            >
              {s.label}
            </Button>
          ))}
        </div>
      </div>
    </aside>
  );
}
