// @vitest-environment jsdom
/** S29：P12 / P13 左栏会话列表加载中、加载失败走附录 F common.loading、common.load_failed。期望文案只从 COPY 读取。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { COPY } from '@/lib/generated/error-map';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ConvList } from '@/app/chat/_components/ConvList';
import type { ConvType } from '@/lib/chat/api';

const LIST = '*/api/v1/conversations';

function renderList(type: ConvType) {
  nav.pathname = type === 'reading' ? '/reading' : '/chat';
  return renderWithProviders(
    <ConvList
      type={type}
      createLabel={type === 'reading' ? '+ 新建读书会话' : '+ 新建对话'}
      onCreate={() => undefined}
    />,
  );
}

function listType(request: Request) {
  return new URL(request.url).searchParams.get('type');
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
});
afterEach(() => cleanup());

describe('S29 会话列表 common.loading / common.load_failed', () => {
  it('S29 common.loading：对话左栏加载中有骨架，文案等于 COPY', async () => {
    server.use(
      http.get(LIST, async ({ request }) => {
        if (listType(request) !== 'chat') return;
        await delay('infinite');
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    renderList('chat');
    const skeleton = await screen.findByTestId('conv-list-skeleton');
    expect(skeleton.getAttribute('data-cell')).toBe('S29');
    expect(skeleton.querySelectorAll('[aria-hidden]').length).toBeGreaterThan(0);
    const copy = skeleton.querySelector('[data-copy-key="common.loading"]');
    expect(copy?.textContent).toBe(COPY['common.loading']);
    expect(screen.queryByTestId('conv-list-failed')).toBeNull();
    expect(screen.getByRole('button', { name: '+ 新建对话' })).toBeTruthy();
  });

  it('S29 common.loading：读书左栏加载中有骨架，文案等于 COPY', async () => {
    server.use(
      http.get(LIST, async ({ request }) => {
        if (listType(request) !== 'reading') return;
        await delay('infinite');
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    renderList('reading');
    const skeleton = await screen.findByTestId('conv-list-skeleton');
    const copy = skeleton.querySelector('[data-copy-key="common.loading"]');
    expect(copy?.textContent).toBe(COPY['common.loading']);
    expect(screen.queryByTestId('conv-list-failed')).toBeNull();
    expect(screen.getByRole('button', { name: '+ 新建读书会话' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '今天' })).toBeNull();
  });

  it('S29 common.load_failed：对话列表 500 显示失败文案，点一次重试只再请求 1 次', async () => {
    let n = 0;
    server.use(
      http.get(LIST, ({ request }) => {
        if (listType(request) !== 'chat') return;
        n += 1;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
      }),
    );
    renderList('chat');
    const failed = await screen.findByTestId('conv-list-failed');
    const copy = failed.querySelector('[data-copy-key="common.load_failed"]');
    expect(copy?.textContent).toBe(COPY['common.load_failed']);
    expect(within(failed).getByRole('button', { name: '重试' }).textContent).toBe('重试');
    expect(screen.queryByTestId('conv-list-skeleton')).toBeNull();

    const started: string[] = [];
    const onStart = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      if (
        request.method === 'GET' &&
        url.pathname.endsWith('/conversations') &&
        url.searchParams.get('type') === 'chat'
      ) {
        started.push(url.pathname + url.search);
      }
    };
    server.events.on('request:start', onStart);
    const before = n;
    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    try {
      await waitFor(() => expect(n).toBe(before + 1));
      expect(started).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 100));
      expect(n).toBe(before + 1);
      expect(started).toHaveLength(1);
      expect(screen.getByTestId('conv-list-failed')).toBeTruthy();
    } finally {
      server.events.removeListener('request:start', onStart);
    }
  });

  it('S29 common.load_failed：读书列表 500 显示失败文案，点一次重试只再请求 1 次', async () => {
    let n = 0;
    server.use(
      http.get(LIST, ({ request }) => {
        if (listType(request) !== 'reading') return;
        n += 1;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
      }),
    );
    renderList('reading');
    const failed = await screen.findByTestId('conv-list-failed');
    expect(failed.querySelector('[data-copy-key="common.load_failed"]')?.textContent).toBe(
      COPY['common.load_failed'],
    );
    const started: string[] = [];
    const onStart = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      if (
        request.method === 'GET' &&
        url.pathname.endsWith('/conversations') &&
        url.searchParams.get('type') === 'reading'
      ) {
        started.push(url.pathname);
      }
    };
    server.events.on('request:start', onStart);
    const before = n;
    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    try {
      await waitFor(() => expect(n).toBe(before + 1));
      await new Promise((r) => setTimeout(r, 100));
      expect(n).toBe(before + 1);
      expect(started).toHaveLength(1);
    } finally {
      server.events.removeListener('request:start', onStart);
    }
  });

  it('S29 common.load_failed：对话重试成功后列出会话，加载与失败文案都消失', async () => {
    let n = 0;
    server.use(
      http.get(LIST, ({ request }) => {
        if (listType(request) !== 'chat') return;
        n += 1;
        if (n === 1) {
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
        }
        return HttpResponse.json({
          items: [
            {
              id: 'c-loaded',
              type: 'chat',
              title: '加载回来的会话',
              updated_at: '2026-10-28T02:00:00.000Z',
            },
          ],
          next_cursor: null,
        });
      }),
    );
    renderList('chat');
    fireEvent.click(
      within(await screen.findByTestId('conv-list-failed')).getByRole('button', { name: '重试' }),
    );
    expect(await screen.findByRole('button', { name: '加载回来的会话' })).toBeTruthy();
    expect(screen.queryByTestId('conv-list-failed')).toBeNull();
    expect(screen.queryByTestId('conv-list-skeleton')).toBeNull();
    expect(document.querySelector('[data-copy-key="common.loading"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="common.load_failed"]')).toBeNull();
  });

  it('S29 common.load_failed：读书重试成功后列出书名，加载与失败文案都消失', async () => {
    let n = 0;
    server.use(
      http.get(LIST, ({ request }) => {
        if (listType(request) !== 'reading') return;
        n += 1;
        if (n === 1) {
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
        }
        return HttpResponse.json({
          items: [
            {
              id: 'r-loaded',
              type: 'reading',
              book_title: '虚构的书',
              updated_at: '2026-10-28T02:00:00.000Z',
            },
          ],
          next_cursor: null,
        });
      }),
    );
    renderList('reading');
    fireEvent.click(
      within(await screen.findByTestId('conv-list-failed')).getByRole('button', { name: '重试' }),
    );
    expect(await screen.findByRole('button', { name: '虚构的书' })).toBeTruthy();
    expect(screen.queryByTestId('conv-list-failed')).toBeNull();
    expect(document.querySelector('[data-copy-key="common.loading"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="common.load_failed"]')).toBeNull();
  });
});
