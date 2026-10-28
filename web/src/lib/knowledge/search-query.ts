'use client';
/** P07 检索：offset 分页（每页 20），不计限额。 */
import { useInfiniteQuery } from '@tanstack/react-query';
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
    queryFn: ({ pageParam, signal }) =>
      search({ ...p!, offset: pageParam, limit: SEARCH_PAGE }, signal),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.has_more ? all.reduce((n, pg) => n + pg.items.length, 0) : undefined,
    enabled: !!p?.query.trim(),
  });
