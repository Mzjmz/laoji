'use client';
/** P04 筛选：难度（初级 / 中级 / 高级，未选不传 difficulty）、排序（默认更新时间倒序）。 */
import { Button } from '@/components/ui/Button';
import type { Difficulty } from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL } from '@/lib/knowledge/labels';
import type { EntryListSort } from '@/lib/knowledge/queries';
import { touchTarget } from '@/lib/responsive';

const DIFFICULTIES: Difficulty[] = ['junior', 'mid', 'senior'];

/** difficulty 缺省表示不限；sort 始终有值，默认 updated_desc。 */
export type EntryFilterValue = {
  difficulty?: Difficulty;
  sort: EntryListSort;
};

export const INITIAL_ENTRY_FILTERS: EntryFilterValue = { sort: 'updated_desc' };

const SORTS: { value: EntryListSort; label: string }[] = [
  { value: 'updated_desc', label: '更新时间' },
  { value: 'created_desc', label: '创建时间' },
  { value: 'title_asc', label: '标题' },
];

export function EntryFilters({
  value,
  onChange,
}: {
  value: EntryFilterValue;
  onChange: (next: EntryFilterValue) => void;
}) {
  return (
    <section
      data-testid="entry-filters"
      data-difficulty={value.difficulty ?? 'any'}
      data-sort={value.sort}
      aria-label="筛选"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <p className="text-sm text-ink">筛选</p>
      <div className="flex min-w-0 flex-col gap-2">
        <span id="entry-difficulty-label" className="text-xs text-fg-2">
          难度
        </span>
        <div role="group" aria-labelledby="entry-difficulty-label" className="flex flex-wrap gap-2">
          {DIFFICULTIES.map((d) => (
            <Button
              key={d}
              type="button"
              size="sm"
              variant={value.difficulty === d ? 'primary' : 'secondary'}
              className={`${touchTarget} max-w-full`}
              aria-pressed={value.difficulty === d}
              data-testid={`entry-difficulty-${d}`}
              onClick={() =>
                onChange({ ...value, difficulty: value.difficulty === d ? undefined : d })
              }
            >
              {DIFFICULTY_LABEL[d]}
            </Button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <span id="entry-sort-label" className="text-xs text-fg-2">
          排序
        </span>
        <div role="group" aria-labelledby="entry-sort-label" className="flex flex-wrap gap-2">
          {SORTS.map((s) => (
            <Button
              key={s.value}
              type="button"
              size="sm"
              variant={value.sort === s.value ? 'primary' : 'secondary'}
              className={`${touchTarget} max-w-full`}
              aria-pressed={value.sort === s.value}
              data-testid={`entry-sort-${s.value}`}
              onClick={() => {
                if (value.sort === s.value) return;
                onChange({ ...value, sort: s.value });
              }}
            >
              {s.label}
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}
