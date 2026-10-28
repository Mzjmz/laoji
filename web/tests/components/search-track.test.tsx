// @vitest-environment jsdom
/**
 * Q35-01：P07 首页检索成功后上报 search。
 * 翻页、同一查询的缓存命中、失败都不上报。props 只有 mode、result_count、latency_ms。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';
import { _resetTrack, flush } from '@/lib/track';
import { knowledgeHandlers } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { MOCK_BASE } from '@/mocks/utils';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/search',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const QUERY = 'zzquery-tilt-词';
const OTHER = 'zzother-tilt-词';

type SearchReq = { query?: string; offset?: number; mode?: string };
type Tracked = { name?: string; props?: Record<string, unknown> };

let behavior: 'ok' | 'page' | 'fail' | 'count' = 'ok';
const searchBodies: SearchReq[] = [];
const posted: Tracked[][] = [];

function hit(id: string) {
  return { entry: { id, title: id, excerpt: 'x' }, match_type: 'keyword' as const, highlights: [] };
}

beforeEach(() => {
  behavior = 'ok';
  searchBodies.length = 0;
  posted.length = 0;
  _resetTrack();
  server.use(
    http.post(`${MOCK_BASE}/search`, async ({ request }) => {
      const body = (await request.json()) as SearchReq;
      searchBodies.push(body);
      if (behavior === 'fail') {
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR', details: {}, request_id: 'mock' },
          { status: 500 },
        );
      }
      const offset = body.offset ?? 0;
      if (behavior === 'page') {
        return HttpResponse.json({
          items: [hit(offset > 0 ? 'hit-2' : 'hit-1')],
          has_more: offset === 0,
          total: 8,
          mode_used: body.mode ?? 'hybrid',
          degraded: false,
        });
      }
      if (behavior === 'count') {
        return HttpResponse.json({
          items: [hit('n1'), hit('n2')],
          has_more: false,
          mode_used: 'hybrid',
          degraded: false,
        });
      }
      return HttpResponse.json({
        items: [hit('a')],
        has_more: false,
        total: 7,
        mode_used: 'semantic',
        degraded: false,
      });
    }),
    http.post(`${MOCK_BASE}/events`, async ({ request }) => {
      const body = (await request.json()) as { events?: Tracked[] };
      posted.push(body.events ?? []);
      return new HttpResponse(null, { status: 202 });
    }),
    ...knowledgeHandlers,
  );
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

async function submit(q: string) {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value: q } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('search-submit'));
  });
}

async function searchEvents() {
  await flush();
  return posted.flat().filter((event) => event.name === 'search');
}

describe('P07 search 埋点', () => {
  it('一次搜索恰好 1 条，props 只有 mode、result_count、latency_ms，事件体不含检索词', async () => {
    renderWithProviders(<SearchScreen />);
    fireEvent.change(screen.getByTestId('search-mode'), { target: { value: 'keyword' } });
    await submit(QUERY);
    await screen.findByTestId('search-hit');
    const events = await searchEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.props).toEqual({
      mode: 'keyword',
      result_count: 7,
      latency_ms: expect.any(Number),
    });
    const latency = events[0]?.props?.latency_ms;
    expect(Number.isInteger(latency)).toBe(true);
    expect(latency).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(posted)).not.toContain(QUERY);
    expect(searchBodies.map((body) => body.query)).toEqual([QUERY]);

    await submit(QUERY);
    await screen.findByTestId('search-hit');
    expect(searchBodies).toHaveLength(1);
    expect(await searchEvents()).toHaveLength(1);
  });

  it('翻页后仍是 1 条', async () => {
    behavior = 'page';
    renderWithProviders(<SearchScreen />);
    await submit(QUERY);
    await screen.findByTestId('search-hit');
    expect(await searchEvents()).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByTestId('search-more'));
    });
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(2));
    expect(searchBodies.map((body) => body.offset)).toEqual([0, 1]);
    const events = await searchEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.props).toMatchObject({ mode: 'hybrid', result_count: 8 });
    expect(JSON.stringify(posted)).not.toContain(QUERY);
  });

  it('检索失败不上报', async () => {
    behavior = 'fail';
    renderWithProviders(<SearchScreen />);
    await submit(QUERY);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(searchBodies).toHaveLength(1);
    expect(await searchEvents()).toEqual([]);
    expect(JSON.stringify(posted)).not.toContain(QUERY);
  });

  it('没有 total 时 result_count 取首页条数；回到同一查询不再上报', async () => {
    behavior = 'count';
    renderWithProviders(<SearchScreen />);
    await submit(QUERY);
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(2));
    expect((await searchEvents())[0]?.props).toMatchObject({
      mode: 'hybrid',
      result_count: 2,
    });

    await submit(OTHER);
    await waitFor(() => expect(searchBodies.map((body) => body.query)).toEqual([QUERY, OTHER]));
    expect(await searchEvents()).toHaveLength(2);

    await submit(QUERY);
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(2));
    expect(searchBodies.map((body) => body.query)).toEqual([QUERY, OTHER]);
    expect(await searchEvents()).toHaveLength(2);
    expect(JSON.stringify(posted)).not.toContain(QUERY);
    expect(JSON.stringify(posted)).not.toContain(OTHER);
  });
});
