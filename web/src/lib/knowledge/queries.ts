'use client';
/** FE-3 查询 hooks（React Query）：空间、分类、条目列表（cursor 分页）、条目详情、当前用户。 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { qk } from '@/lib/api/hooks';
import { getMe } from '@/lib/auth/api';
import { getEntry, listCategories, listEntries, listSpaces } from './api';

export const PAGE_SIZE = 20;
export interface EntryFilter {
  space_id?: string;
  category_id?: string;
}
export const kqk = {
  spaces: ['spaces'] as const,
  categories: (spaceId: string) => ['spaces', spaceId, 'categories'] as const,
  entries: (f: EntryFilter) => ['entries', f.space_id ?? '', f.category_id ?? ''] as const,
  entry: (id: string) => ['entry', id] as const,
};

export const useMe = () => useQuery({ queryKey: qk.me, queryFn: getMe });
export const useSpaces = () => useQuery({ queryKey: kqk.spaces, queryFn: listSpaces });
export const useCategories = (spaceId?: string) =>
  useQuery({
    queryKey: kqk.categories(spaceId ?? ''),
    queryFn: async () =>
      [...(await listCategories(spaceId!))].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)),
    enabled: !!spaceId,
  });
export const useEntries = (f: EntryFilter) =>
  useInfiniteQuery({
    queryKey: kqk.entries(f),
    queryFn: ({ pageParam }) =>
      listEntries({
        space_id: f.space_id,
        category_id: f.category_id,
        sort: 'updated_desc',
        limit: PAGE_SIZE,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: !!f.space_id,
  });
export const useEntry = (id: string) =>
  useQuery({ queryKey: kqk.entry(id), queryFn: () => getEntry(id) });
