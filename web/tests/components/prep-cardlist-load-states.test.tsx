// @vitest-environment jsdom
/** prep-01 左栏岗位卡列表：加载 common.loading，失败 common.load_failed + 重试，0 张仍是 S30。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { COPY } from '@/lib/generated/error-map';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { PrepApp } from '@/components/prep/PrepApp';

afterEach(() => cleanup());

describe('prep-01 左栏岗位卡列表加载态', () => {
  it('appendix F common.loading：岗位卡列表加载中文案等于 COPY，不显示 S30', async () => {
    server.use(
      http.get('*/api/v1/job-cards', async () => {
        await delay('infinite');
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    renderWithProviders(<PrepApp pollMs={60_000} />);
    const loading = await screen.findByTestId('card-list-loading');
    expect(loading.getAttribute('data-copy-key')).toBe('common.loading');
    expect(loading.textContent).toBe(COPY['common.loading']);
    expect(screen.queryByTestId('empty-cards')).toBeNull();
    expect(screen.queryByTestId('card-list-failed')).toBeNull();
    expect(screen.queryByTestId('card-list')).toBeNull();
    expect(screen.queryByText('还没有岗位卡')).toBeNull();
  });

  it('appendix F common.load_failed：列表失败显示 common.load_failed，点一次重试只再请求 1 次', async () => {
    let n = 0;
    server.use(
      http.get('*/api/v1/job-cards', () => {
        n += 1;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 });
      }),
    );
    renderWithProviders(<PrepApp pollMs={60_000} />);
    const failed = await screen.findByTestId('card-list-failed');
    const copy = failed.querySelector('[data-copy-key="common.load_failed"]');
    expect(copy?.textContent).toBe(COPY['common.load_failed']);
    expect(within(failed).getByRole('button', { name: '重试' }).textContent).toBe('重试');
    expect(screen.queryByTestId('empty-cards')).toBeNull();
    expect(screen.queryByTestId('card-list')).toBeNull();
    expect(screen.queryByText('还没有岗位卡')).toBeNull();

    const started: string[] = [];
    const onStart = ({ request }: { request: Request }) => {
      started.push(`${request.method} ${new URL(request.url).pathname}`);
    };
    server.events.on('request:start', onStart);
    const before = n;
    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    try {
      await waitFor(() => expect(n).toBe(before + 1));
      expect(started.filter((line) => line === 'GET /api/v1/job-cards')).toEqual([
        'GET /api/v1/job-cards',
      ]);
      await new Promise((r) => setTimeout(r, 100));
      expect(n).toBe(before + 1);
      expect(started.filter((line) => line === 'GET /api/v1/job-cards')).toEqual([
        'GET /api/v1/job-cards',
      ]);
    } finally {
      server.events.removeListener('request:start', onStart);
    }
  });

  it('prep-01 S30：0 张岗位卡仍显示 S30，不显示加载或失败', async () => {
    server.use(
      http.get('*/api/v1/job-cards', () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    renderWithProviders(<PrepApp pollMs={60_000} />);
    const empty = await screen.findByTestId('empty-cards');
    expect(empty.getAttribute('data-cell')).toBe('S30');
    const note = empty.querySelector('[data-copy-key="prep.no_card"]');
    expect(note?.textContent).toBe(COPY['prep.no_card']);
    expect(screen.queryByTestId('card-list-loading')).toBeNull();
    expect(screen.queryByTestId('card-list-failed')).toBeNull();
    expect(screen.getByTestId('card-list')).toBeTruthy();
    expect(screen.getByText('我的岗位卡 0 张')).toBeTruthy();
    expect(screen.getByText('还没有岗位卡')).toBeTruthy();
  });
});
