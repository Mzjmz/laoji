// @vitest-environment jsdom
/**
 * T39-07：知识库查询 hooks 的 key、失效，以及 useSearch 分页。
 * search 事件上报在 Q35-01，这里不断言 track。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { makeQueryClient, qk } from '@/lib/api/hooks';
import {
  kqk,
  PAGE_SIZE,
  useCategories,
  useEntries,
  useEntry,
  useMe,
  useSpaces,
  type EntryFilter,
} from '@/lib/knowledge/queries';
import { SEARCH_PAGE, useSearch, type SearchParams } from '@/lib/knowledge/search-query';
import { server } from '@/mocks/node';
import { MOCK_BASE } from '@/mocks/utils';
import { _resetTrack } from '@/lib/track';

type Hit = { path: string; search: string };
type SearchBody = {
  query?: string;
  mode?: string;
  space_ids?: string[];
  difficulty?: string;
  sort?: string;
  offset?: number;
  limit?: number;
};

const hits: Hit[] = [];
const searchBodies: SearchBody[] = [];

function makeQuiet() {
  const qc = makeQueryClient();
  qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
  return qc;
}

function mount<P, R>(hook: (props: P) => R, props: P) {
  const qc = makeQuiet();
  const rendered = renderHook(hook, {
    initialProps: props,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  });
  return { qc, ...rendered };
}

function record(request: Request): void {
  const url = new URL(request.url);
  hits.push({ path: url.pathname, search: url.searchParams.toString() });
}

function lists(path: string): URLSearchParams[] {
  return hits.filter((hit) => hit.path === path).map((hit) => new URLSearchParams(hit.search));
}

function hit(offset: number, index: number) {
  return {
    entry: { id: `h${offset + index}`, title: 't', excerpt: 'x' },
    match_type: 'keyword' as const,
    highlights: [] as string[],
  };
}

beforeEach(() => {
  hits.length = 0;
  searchBodies.length = 0;
  _resetTrack();
  server.use(
    http.post(`${MOCK_BASE}/search`, async ({ request }) => {
      const body = (await request.json()) as SearchBody;
      searchBodies.push(body);
      const offset = body.offset ?? 0;
      const count = offset === 0 ? 20 : offset === 20 ? 5 : 1;
      return HttpResponse.json({
        items: Array.from({ length: count }, (_, index) => hit(offset, index)),
        has_more: offset < 25,
        total: 25,
        mode_used: body.mode ?? 'hybrid',
        degraded: false,
      });
    }),
    http.get(`${MOCK_BASE}/me`, ({ request }) => {
      record(request);
      return HttpResponse.json({ id: 'u1', email: 'a@b.c', onboarded: true, target_roles: [] });
    }),
    http.get(`${MOCK_BASE}/spaces`, ({ request }) => {
      record(request);
      return HttpResponse.json([{ id: 's1', name: 'space', type: 'custom' }]);
    }),
    http.get(`${MOCK_BASE}/spaces/:spaceId/categories`, ({ request, params }) => {
      record(request);
      const spaceId = String(params.spaceId);
      return HttpResponse.json([
        { id: 'c2', space_id: spaceId, name: 'later', sort: 2 },
        { id: 'c1', space_id: spaceId, name: 'earlier', sort: 0 },
      ]);
    }),
    http.get(`${MOCK_BASE}/entries/:entryId`, ({ request, params }) => {
      record(request);
      return HttpResponse.json({
        id: String(params.entryId),
        title: 't',
        content_md: 'm',
        version: 1,
      });
    }),
    http.get(`${MOCK_BASE}/entries`, ({ request }) => {
      record(request);
      const q = new URL(request.url).searchParams;
      const limit = Number(q.get('limit') ?? 0);
      const start = Number(q.get('cursor') ?? 0);
      const total = 45;
      const take = Math.min(limit, Math.max(total - start, 0));
      const items = Array.from({ length: take }, (_, index) => ({
        id: `e${start + index}`,
        title: 't',
        excerpt: 'x',
      }));
      const next = start + take < total ? String(start + take) : null;
      return HttpResponse.json({ items, next_cursor: next });
    }),
  );
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

describe('useSearch', () => {
  it('null、空串和空白检索词不请求', async () => {
    const params = [null, { query: '' }, { query: ' \n ' }] as Array<SearchParams | null>;
    for (const p of params) {
      searchBodies.length = 0;
      const { qc, result, unmount } = mount(() => useSearch(p), undefined as undefined);
      await act(async () => {
        await Promise.resolve();
      });
      expect(result.current.fetchStatus).toBe('idle');
      expect(result.current.isFetched).toBe(false);
      expect(searchBodies).toEqual([]);
      expect(
        qc
          .getQueryCache()
          .getAll()
          .map((query) => query.queryKey),
      ).toEqual([['search', p?.query ?? '', 'hybrid', '', '', 'relevance']]);
      unmount();
    }
  });

  it('每页 limit 为 SEARCH_PAGE，下一页 offset 是已返回条数', async () => {
    expect(SEARCH_PAGE).toBe(20);
    const { qc, result, rerender } = mount((p: SearchParams) => useSearch(p), {
      query: '  tilt  ',
      mode: 'keyword',
      space_ids: ['s1', 's2'],
      difficulty: 'mid',
      sort: 'updated',
    } satisfies SearchParams);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(searchBodies[0]).toEqual({
      query: 'tilt',
      mode: 'keyword',
      space_ids: ['s1', 's2'],
      difficulty: 'mid',
      sort: 'updated',
      offset: 0,
      limit: SEARCH_PAGE,
    });
    expect(
      qc
        .getQueryCache()
        .findAll({ queryKey: ['search'] })
        .map((query) => query.queryKey),
    ).toEqual([['search', '  tilt  ', 'keyword', 's1,s2', 'mid', 'updated']]);
    expect(result.current.hasNextPage).toBe(true);

    const page2 = await act(async () => result.current.fetchNextPage());
    expect(searchBodies[1]).toMatchObject({ offset: 20, limit: SEARCH_PAGE });
    expect(page2.data?.pages).toHaveLength(2);
    expect(page2.hasNextPage).toBe(true);

    const page3 = await act(async () => result.current.fetchNextPage());
    expect(searchBodies[2]).toMatchObject({ offset: 25, limit: SEARCH_PAGE });
    expect(page3.data?.pages).toHaveLength(3);
    expect(page3.data?.pages[2]?.items).toHaveLength(1);
    expect(page3.hasNextPage).toBe(false);
    expect(searchBodies).toHaveLength(3);
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(3));
    expect(result.current.hasNextPage).toBe(false);

    rerender({
      query: '  tilt  ',
      mode: 'keyword',
      space_ids: ['s1', 's2'],
      difficulty: 'mid',
      sort: 'updated',
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(searchBodies).toHaveLength(3);
  });
});

describe('queries.ts hooks', () => {
  it('五个 hook 的 key 与前缀失效互不串', async () => {
    const filter: EntryFilter = {
      space_id: 's1',
      category_id: 'c1',
      difficulty: 'mid',
      sort: 'title_asc',
    };
    const { qc, result } = mount(
      () => ({
        me: useMe(),
        spaces: useSpaces(),
        categories: useCategories('s1'),
        entries: useEntries(filter),
        entry: useEntry('e9'),
      }),
      undefined as undefined,
    );
    await waitFor(() => {
      expect(result.current.me.isSuccess).toBe(true);
      expect(result.current.spaces.isSuccess).toBe(true);
      expect(result.current.categories.isSuccess).toBe(true);
      expect(result.current.entries.isSuccess).toBe(true);
      expect(result.current.entry.isSuccess).toBe(true);
    });
    expect(result.current.categories.data?.map((category) => category.name)).toEqual([
      'earlier',
      'later',
    ]);
    const keys = () =>
      qc
        .getQueryCache()
        .getAll()
        .map((query) => JSON.stringify(query.queryKey))
        .sort();
    expect(keys()).toEqual(
      [qk.me, kqk.spaces, kqk.categories('s1'), kqk.entries(filter), kqk.entry('e9')]
        .map((key) => JSON.stringify(key))
        .sort(),
    );
    expect(lists('/api/v1/me')).toHaveLength(1);
    expect(lists('/api/v1/spaces')).toHaveLength(1);
    expect(lists('/api/v1/spaces/s1/categories')).toHaveLength(1);
    const first = lists('/api/v1/entries')[0];
    expect(first?.get('space_id')).toBe('s1');
    expect(first?.get('category_id')).toBe('c1');
    expect(first?.get('difficulty')).toBe('mid');
    expect(first?.get('sort')).toBe('title_asc');
    expect(first?.get('limit')).toBe(String(PAGE_SIZE));
    expect(first?.has('cursor')).toBe(false);
    expect(lists('/api/v1/entries/e9')).toHaveLength(1);

    await act(async () => {
      await qc.invalidateQueries({ queryKey: qk.me });
    });
    expect(lists('/api/v1/me')).toHaveLength(2);
    expect(lists('/api/v1/spaces')).toHaveLength(1);
    expect(lists('/api/v1/entries')).toHaveLength(1);
    expect(lists('/api/v1/entries/e9')).toHaveLength(1);

    await act(async () => {
      await qc.invalidateQueries({ queryKey: kqk.spaces });
    });
    expect(lists('/api/v1/spaces')).toHaveLength(2);
    expect(lists('/api/v1/spaces/s1/categories')).toHaveLength(2);
    expect(lists('/api/v1/me')).toHaveLength(2);
    expect(lists('/api/v1/entries')).toHaveLength(1);
    expect(lists('/api/v1/entries/e9')).toHaveLength(1);

    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['entries'] });
    });
    expect(lists('/api/v1/entries')).toHaveLength(2);
    expect(lists('/api/v1/entries/e9')).toHaveLength(1);

    await act(async () => {
      await qc.invalidateQueries({ queryKey: kqk.entry('e9') });
    });
    expect(lists('/api/v1/entries/e9')).toHaveLength(2);
    expect(lists('/api/v1/entries')).toHaveLength(2);
  });

  it('没有 spaceId 不请求分类，换空间后 key 跟着变', async () => {
    const idle = mount(() => useCategories(undefined), undefined as undefined);
    await act(async () => {
      await Promise.resolve();
    });
    expect(idle.result.current.fetchStatus).toBe('idle');
    expect(lists('/api/v1/spaces/s1/categories')).toEqual([]);
    expect(
      idle.qc
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([kqk.categories('')]);
    idle.unmount();

    const { result, rerender } = mount((spaceId: string) => useCategories(spaceId), 's1' as string);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(lists('/api/v1/spaces/s1/categories')).toHaveLength(1);
    rerender('s2');
    await waitFor(() => expect(lists('/api/v1/spaces/s2/categories')).toHaveLength(1));
    expect(result.current.data?.every((category) => category.space_id === 's2')).toBe(true);
  });

  it('条目按 PAGE_SIZE 分页；筛选一变丢掉 cursor，切回同一筛选会再请求', async () => {
    expect(PAGE_SIZE).toBe(20);
    const base: EntryFilter = { space_id: 's1', difficulty: 'mid' };
    const blocked = mount(() => useEntries({}), undefined as undefined);
    await act(async () => {
      await Promise.resolve();
    });
    expect(blocked.result.current.fetchStatus).toBe('idle');
    expect(lists('/api/v1/entries')).toEqual([]);
    expect(
      blocked.qc
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([kqk.entries({})]);
    blocked.unmount();
    hits.length = 0;

    const { qc, result, rerender } = mount((filter: EntryFilter) => useEntries(filter), base);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const page1 = lists('/api/v1/entries')[0];
    expect(page1?.get('limit')).toBe('20');
    expect(page1?.get('sort')).toBe('updated_desc');
    expect(page1?.has('cursor')).toBe(false);
    expect(page1?.has('category_id')).toBe(false);
    expect(
      qc
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([kqk.entries(base)]);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    expect(lists('/api/v1/entries')[1]?.get('cursor')).toBe('20');

    rerender({ space_id: 's1', difficulty: 'senior', sort: 'created_desc' });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const switched = lists('/api/v1/entries').at(-1);
    expect(switched?.get('difficulty')).toBe('senior');
    expect(switched?.get('sort')).toBe('created_desc');
    expect(switched?.has('cursor')).toBe(false);
    expect(
      lists('/api/v1/entries').filter((query) => query.get('difficulty') === 'senior'),
    ).toHaveLength(1);

    rerender(base);
    await waitFor(() => {
      const again = lists('/api/v1/entries').filter(
        (query) => query.get('difficulty') === 'mid' && !query.has('cursor'),
      );
      expect(again.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('换条目 id 后请求新的详情 key', async () => {
    const { qc, result, rerender } = mount((id: string) => useEntry(id), 'e1' as string);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(lists('/api/v1/entries/e1')).toHaveLength(1);
    rerender('e2');
    await waitFor(() => expect(result.current.data?.id).toBe('e2'));
    expect(lists('/api/v1/entries/e2')).toHaveLength(1);
    const keys = qc
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys).toEqual(expect.arrayContaining([kqk.entry('e1'), kqk.entry('e2')]));
  });
});
