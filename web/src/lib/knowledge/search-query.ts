'use client';
/**
 * P07 检索：offset 分页（每页 20），不计限额。
 * 首页请求成功后上报 search。offset>0、失败、同一查询的缓存命中不上报
 * （缓存命中不进 queryFn）。props 只有 mode、result_count、latency_ms，不含检索词。
 */
import { useInfiniteQuery } from '@tanstack/react-query';
import { track } from '@/lib/track';
import { search, type SearchBody } from './api';

export const SEARCH_PAGE = 20;
export type SearchParams = Pick<SearchBody, 'query' | 'mode' | 'space_ids' | 'difficulty' | 'sort'>;

export const useSearch = (p: SearchParams | null) =>
  useInfiniteQuery({
    queryKey: [
      'search',
      p?.query ?? '',
      p?.mode ?? 'hybrid',
      (p?.space_ids ?? []).join(','),
      p?.difficulty ?? '',
      p?.sort ?? 'relevance',
    ],
    queryFn: async ({ pageParam, signal }) => {
      const started = performance.now();
      const result = await search({ ...p!, offset: pageParam, limit: SEARCH_PAGE }, signal);
      if (pageParam === 0) {
        track('search', {
          mode: p?.mode ?? 'hybrid',
          result_count: result.total ?? result.items.length,
          latency_ms: Math.round(performance.now() - started),
        });
      }
      return result;
    },
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.has_more ? all.reduce((n, pg) => n + pg.items.length, 0) : undefined,
    enabled: !!p?.query.trim(),
  });
