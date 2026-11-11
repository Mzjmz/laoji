'use client';
/**
 * P07 检索。输入停顿 300ms 后 setParams（F07，每页 20，不计限额）；
 * 回车与搜索按钮立即提交并取消等待。
 * 高亮、命中总数、命中方式、降级（AC-07-5）、空结果 S9 +「去问 AI」（AC-07-3）、空间筛选（AC-07-4）。
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { t } from '@/lib/i18n';
import type { SearchBody, SearchHit } from '@/lib/knowledge/api';
import { MATCH_LABEL, MODE_LABEL, splitMarks } from '@/lib/knowledge/highlight';
import { useSpaces } from '@/lib/knowledge/queries';
import { useSearch, type SearchParams } from '@/lib/knowledge/search-query';
import { narrowPage, narrowSelect, touchTarget } from '@/lib/responsive';
import { LoadFailed } from '../../_components/LoadFailed';
import {
  INITIAL_SEARCH_FILTERS,
  SearchFilters,
  mergeSearchFilters,
  type SearchFilterValue,
} from './SearchFilters';
import { HitScore, SearchSummary } from './SearchSummary';
import { SearchClear } from './SearchClear';

type Mode = NonNullable<SearchBody['mode']>;
const selectCls = `h-11 rounded border border-border bg-card px-4 text-sm text-ink ${narrowSelect} sm:w-auto`;
/** F07：连续输入停顿这么久才检索。回车和搜索按钮不走这段等待。 */
const SEARCH_DEBOUNCE_MS = 300;

/** 与结果摘要同一句。给屏幕阅读器的播报不另写句子。 */
export function searchCountLine(total: number, mode: string): string {
  return `共 ${total} 条 · ${mode}`;
}

function Marked({ s }: { s: string }) {
  return (
    <>
      {splitMarks(s).map((p, i) =>
        p.mark ? (
          <mark key={i} className="rounded bg-primary-soft text-primary-deep">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function Hit({ h }: { h: SearchHit }) {
  const e = h.entry;
  const snippet = h.highlights?.[0];
  return (
    <li data-testid="search-hit" className="min-w-0 rounded-card bg-card p-4 shadow-card">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Link href={`/knowledge/entries/${e?.id}`} className="min-w-0 break-words text-sm text-ink">
          {e?.title}
        </Link>
        {h.match_type && (
          <span data-testid="match-type" className="rounded-full bg-muted px-2 text-xs text-fg-2">
            {MATCH_LABEL[h.match_type]}
          </span>
        )}
        <HitScore score={h.score} />
      </div>
      <p data-testid="hit-snippet" className="mt-2 line-clamp-2 break-words text-xs text-fg-2">
        {snippet ? <Marked s={snippet} /> : e?.excerpt}
      </p>
      <p className="mt-2 text-xs text-fg-3">
        {[h.space_name, h.category_name].filter(Boolean).join(' / ')}
      </p>
    </li>
  );
}

export function SearchScreen() {
  const sp = useSearchParams();
  const spaces = useSpaces();
  const [q, setQ] = useState(sp?.get('q') ?? '');
  const [mode, setMode] = useState<Mode>('hybrid');
  const [spaceId, setSpaceId] = useState('');
  const [filters, setFilters] = useState<SearchFilterValue>(INITIAL_SEARCH_FILTERS);
  const [params, setParams] = useState<SearchParams | null>(() => {
    const init = sp?.get('q')?.trim();
    return init ? { query: init, mode: 'hybrid' } : null;
  });
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draft = useRef({ mode, spaceId, filters });
  draft.current = { mode, spaceId, filters };
  useEffect(() => {
    const timer = pending;
    return () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, []);
  const res = useSearch(params);
  const first = res.data?.pages[0];
  const hits = res.data?.pages.flatMap((p) => p.items) ?? [];
  const [countLive, setCountLive] = useState('');
  const nextCountLine =
    params && !res.isPending && !res.isError
      ? searchCountLine(
          first?.total ?? hits.length,
          MODE_LABEL[first?.mode_used ?? params.mode ?? 'hybrid'],
        )
      : !params || res.isError
        ? ''
        : null;
  if (nextCountLine !== null && nextCountLine !== countLive) setCountLive(nextCountLine);

  const clearPending = () => {
    if (pending.current !== null) {
      clearTimeout(pending.current);
      pending.current = null;
    }
  };

  const runSearch = (query: string) => {
    const cur = draft.current;
    setParams(
      mergeSearchFilters(
        { query, mode: cur.mode, space_ids: cur.spaceId ? [cur.spaceId] : undefined },
        cur.filters,
      ),
    );
  };

  const submit = () => {
    clearPending();
    const query = q.trim();
    if (!query) return;
    runSearch(query);
  };

  const onQueryChange = (value: string) => {
    setQ(value);
    clearPending();
    const query = value.trim();
    if (!query) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      runSearch(query);
    }, SEARCH_DEBOUNCE_MS);
  };

  return (
    <section data-page="P07" className={`flex flex-col gap-4 ${narrowPage}`}>
      <SearchFilters
        filters={filters}
        setFilters={setFilters}
        params={params}
        setParams={setParams}
      />
      <form
        role="search"
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="knowledge-search-q" className="sr-only">
          搜索
        </label>
        <Input
          id="knowledge-search-q"
          data-testid="search-input"
          aria-label="搜索"
          className="min-w-0 basis-full sm:flex-1 sm:basis-auto"
          maxLength={200}
          value={q}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="搜索知识库"
        />
        <SearchClear value={q} onChange={onQueryChange} />
        <select
          aria-label="检索模式"
          data-testid="search-mode"
          className={selectCls}
          value={mode}
          onChange={(e) => setMode(e.target.value as Mode)}
        >
          {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
            <option key={m} value={m}>
              {MODE_LABEL[m]}
            </option>
          ))}
        </select>
        <select
          aria-label="空间筛选"
          data-testid="search-space"
          className={selectCls}
          value={spaceId}
          onChange={(e) => setSpaceId(e.target.value)}
        >
          <option value="">全部空间</option>
          {spaces.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <Button
          type="submit"
          data-testid="search-submit"
          className={touchTarget}
          disabled={!q.trim()}
        >
          搜索
        </Button>
      </form>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {countLive}
      </p>
      {!params ? null : res.isPending ? (
        <div data-testid="search-skeleton" className="flex flex-col gap-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : res.isError ? (
        <LoadFailed onRetry={() => void res.refetch()} />
      ) : (
        <>
          {first?.degraded && (
            <p
              role="status"
              data-testid="search-degraded"
              data-copy-key="search.degraded"
              className="text-xs text-orange-deep"
            >
              {t('search.degraded')}
            </p>
          )}
          {hits.length === 0 ? (
            <div data-cell="S9">
              <EmptyState
                pose="notfound"
                title={t('search.empty', { q: params.query })}
                action={
                  <Button asChild variant="secondary">
                    <Link href={`/chat?q=${encodeURIComponent(params.query)}`} data-testid="ask-ai">
                      去问 AI
                    </Link>
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              <p data-testid="search-summary" className="text-xs text-fg-2">
                {searchCountLine(
                  first?.total ?? hits.length,
                  MODE_LABEL[first?.mode_used ?? params.mode ?? 'hybrid'],
                )}
              </p>
              <SearchSummary query={params.query} total={first?.total ?? hits.length} />
              <ul className="flex w-full min-w-0 flex-col gap-4">
                {hits.map((h) => (
                  <Hit key={h.entry?.id} h={h} />
                ))}
              </ul>
              {res.hasNextPage && (
                <Button
                  type="button"
                  variant="secondary"
                  data-testid="search-more"
                  disabled={res.isFetchingNextPage}
                  onClick={() => void res.fetchNextPage()}
                >
                  {res.isFetchingNextPage ? (
                    <span data-copy-key="common.loading">{t('common.loading')}</span>
                  ) : (
                    <span data-copy-key="common.load_more">{t('common.load_more')}</span>
                  )}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
