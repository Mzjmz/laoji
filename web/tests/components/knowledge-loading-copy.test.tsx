// @vitest-environment jsdom
/** S29：知识库加载中 / 加载失败走附录 F common.loading、common.load_failed。期望文案只从 COPY 读取。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({ suspend: false }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => {
    if (nav.suspend) throw new Promise(() => {});
    return new URLSearchParams();
  },
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';
import KnowledgeNewPage from '@/app/knowledge/new/page';

const renderList = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

beforeEach(() => {
  nav.suspend = false;
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

const hit = {
  entry: { id: 'a', title: '甲', excerpt: '摘' },
  match_type: 'keyword' as const,
  highlights: [] as string[],
};

describe('S29 common.loading / common.load_failed', () => {
  it('S29 common.load_failed：失败文案等于 COPY，点一次重试只再请求 1 次', async () => {
    let n = 0;
    server.use(
      http.get('*/api/v1/spaces', () => {
        n += 1;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
      }),
    );
    renderList();
    const failed = await screen.findByTestId('spaces-failed');
    const copy = failed.querySelector('[data-copy-key="common.load_failed"]');
    expect(copy?.textContent).toBe(COPY['common.load_failed']);
    expect(within(failed).getByRole('button', { name: '重试' }).textContent).toBe('重试');

    const started: string[] = [];
    const onStart = ({ request }: { request: Request }) => {
      started.push(`${request.method} ${new URL(request.url).pathname}`);
    };
    server.events.on('request:start', onStart);
    const before = n;
    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    try {
      await waitFor(() => expect(n).toBe(before + 1));
      expect(started.filter((line) => line === 'GET /api/v1/spaces')).toEqual([
        'GET /api/v1/spaces',
      ]);
      await new Promise((r) => setTimeout(r, 100));
      expect(n).toBe(before + 1);
      expect(started.filter((line) => line === 'GET /api/v1/spaces')).toEqual([
        'GET /api/v1/spaces',
      ]);
    } finally {
      server.events.removeListener('request:start', onStart);
    }
  });

  it('S29 common.loading：条目加载更多进行中文案等于 COPY', async () => {
    server.use(
      http.get('*/api/v1/entries', async ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (cursor) {
          await delay('infinite');
          return HttpResponse.json({ items: [], next_cursor: null });
        }
        return HttpResponse.json({
          items: [
            {
              id: 'e1',
              title: '条目甲',
              excerpt: '摘要',
              updated_at: '2026-01-02T00:00:00.000Z',
              status: 'active',
              source_type: 'manual',
            },
          ],
          next_cursor: '20',
        });
      }),
    );
    renderList();
    fireEvent.click(await screen.findByTestId('load-more'));
    await waitFor(() => {
      const el = screen.getByTestId('load-more').querySelector('[data-copy-key="common.loading"]');
      expect(el?.textContent).toBe(COPY['common.loading']);
    });
  });

  it('S29 common.loading：搜索加载更多进行中文案等于 COPY', async () => {
    server.use(
      http.post('*/api/v1/search', async ({ request }) => {
        const body = (await request.clone().json()) as { offset?: number };
        if ((body.offset ?? 0) > 0) {
          await delay('infinite');
          return HttpResponse.json({
            items: [],
            has_more: true,
            total: 2,
            mode_used: 'hybrid',
            degraded: false,
          });
        }
        return HttpResponse.json({
          items: [hit],
          has_more: true,
          total: 2,
          mode_used: 'hybrid',
          degraded: false,
        });
      }),
    );
    renderWithProviders(<SearchScreen />);
    fireEvent.change(screen.getByTestId('search-input'), { target: { value: '甲' } });
    fireEvent.click(screen.getByTestId('search-submit'));
    fireEvent.click(await screen.findByTestId('search-more'));
    await waitFor(() => {
      const el = screen
        .getByTestId('search-more')
        .querySelector('[data-copy-key="common.loading"]');
      expect(el?.textContent).toBe(COPY['common.loading']);
    });
  });

  it('S29 common.loading：新建笔记 Suspense 回退文案等于 COPY', async () => {
    nav.suspend = true;
    renderWithProviders(<KnowledgeNewPage />);
    const el = await screen.findByText(COPY['common.loading']);
    expect(el.getAttribute('data-copy-key')).toBe('common.loading');
    expect(el.textContent).toBe(COPY['common.loading']);
  });
});
