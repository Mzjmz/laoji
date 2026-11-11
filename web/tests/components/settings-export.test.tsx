// @vitest-environment jsdom
/**
 * P14 数据导出。文案走附录 F：export.empty、export.go_new、export.link_expired、quota.exhausted、auth.rate_limited。
 * zip 路径与文件名里的「/」→「_」仍由 web/tests/server/export/ac-f14.test.ts 断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({ path: '/settings' }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => nav.path,
  useParams: () => ({}),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: () => undefined,
  }),
}));

import SettingsLayout from '@/app/settings/layout';
import SettingsPage from '@/app/settings/page';
import ExportPage from '@/app/settings/export/page';

const SPACE_A = '11111111-1111-4111-8111-111111111111';
const SPACE_B = '22222222-2222-4222-8222-222222222222';
const EXPORT_ID = '33333333-3333-4333-8333-333333333333';
const DOWNLOAD = 'https://example.invalid/export.zip';

const posts: unknown[] = [];
let nextGetExpires = false;

function spaces(rows: { id: string; name: string; entry_count: number }[]) {
  return http.get('*/api/v1/spaces', () => HttpResponse.json(rows));
}

function entries(items: { title: string }[]) {
  return http.get('*/api/v1/entries', () => HttpResponse.json({ items, next_cursor: null }));
}

function exportApi(post: Response | (() => Response)) {
  return [
    http.post('*/api/v1/exports', async ({ request }) => {
      posts.push(await request.json());
      return typeof post === 'function' ? post() : post;
    }),
    http.get('*/api/v1/exports/:exportId', () => {
      if (nextGetExpires) {
        return HttpResponse.json(
          { code: 'GONE', message: '导出已过期', details: { reason: 'expired' } },
          { status: 410 },
        );
      }
      return HttpResponse.json({
        id: EXPORT_ID,
        scope: 'all',
        status: 'succeeded',
        download_url: DOWNLOAD,
        expires_at: '2026-10-29T02:00:00.000Z',
      });
    }),
  ];
}

function queued() {
  return HttpResponse.json(
    { id: EXPORT_ID, scope: 'all', status: 'queued', download_url: null, expires_at: null },
    { status: 202 },
  );
}

function button() {
  return screen.getByRole('button', { name: '导出' }) as HTMLButtonElement;
}

async function exportReady() {
  await screen.findByRole('heading', { name: '数据导出' });
  await waitFor(() => expect(button().disabled).toBe(false));
}

beforeEach(() => {
  posts.length = 0;
  nextGetExpires = false;
  nav.path = '/settings/export';
  localStorage.clear();
  vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('设置子导航与额度卡', () => {
  it('设置子导航显示数据导出', () => {
    nav.path = '/settings';
    renderWithProviders(
      <SettingsLayout>
        <SettingsPage />
      </SettingsLayout>,
    );
    const sub = screen.getByRole('navigation', { name: '设置' });
    expect(
      within(sub)
        .getAllByRole('link')
        .map((el) => el.textContent),
    ).toEqual(['账号与用量', '数据导出', '协议与隐私', '关于老己']);
    expect(within(sub).getByRole('link', { name: '数据导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
  });

  it('额度卡显示导出并链到数据导出', () => {
    nav.path = '/settings';
    renderWithProviders(<SettingsPage />);
    const card = screen.getByRole('region', { name: '今日剩余额度' });
    const link = within(card).getByRole('link', { name: '导出' });
    expect(link.textContent).toBe('导出');
    expect(link.getAttribute('href')).toBe('/settings/export');
  });

  it('数据导出页放在设置外壳里只有一个 main', () => {
    nav.path = '/settings/export';
    renderWithProviders(
      <SettingsLayout>
        <ExportPage />
      </SettingsLayout>,
    );
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: '数据导出' })).toBeTruthy();
  });
});

describe('数据导出面板', () => {
  it('AC-14-1 两个空间共 10 条，导出全部后出现下载链接', async () => {
    server.use(
      spaces([
        { id: SPACE_A, name: '空间甲', entry_count: 5 },
        { id: SPACE_B, name: '空间乙', entry_count: 5 },
      ]),
      entries(Array.from({ length: 10 }, (_, index) => ({ title: `条${index + 1}` }))),
      ...exportApi(queued),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    expect(screen.queryByRole('link', { name: t('export.go_new') })).toBeNull();
    expect(screen.getByRole('radio', { name: '全部' })).toBeTruthy();
    fireEvent.click(button());
    await waitFor(() => expect(posts).toEqual([{ scope: 'all' }]));
    const link = await screen.findByRole('link', { name: '下载' });
    expect(link.getAttribute('href')).toBe(DOWNLOAD);
  });

  it('AC-14-2 标题含「/」的条目所在空间可以导出', async () => {
    server.use(
      spaces([{ id: SPACE_A, name: '算法笔记', entry_count: 1 }]),
      entries([{ title: '二分/查找' }]),
      ...exportApi(queued),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    fireEvent.click(screen.getByRole('radio', { name: '指定空间' }));
    await waitFor(() => expect(button().disabled).toBe(false));
    expect((screen.getByRole('combobox', { name: '空间' }) as HTMLSelectElement).value).toBe(
      SPACE_A,
    );
    fireEvent.click(button());
    await waitFor(() => expect(posts).toEqual([{ scope: 'space', space_id: SPACE_A }]));
  });

  it('AC-14-3 没有条目时按钮置灰，提示 export.empty', async () => {
    server.use(spaces([{ id: SPACE_A, name: '空空间', entry_count: 0 }]), entries([]));
    renderWithProviders(<ExportPage />);
    await screen.findByRole('heading', { name: '数据导出' });
    await waitFor(() => {
      expect(document.querySelector('[data-copy-key="export.empty"]')?.textContent).toBe(
        t('export.empty'),
      );
    });
    expect(button().disabled).toBe(true);
    const goNew = screen.getByRole('link', { name: t('export.go_new') });
    expect(goNew.getAttribute('href')).toBe('/knowledge/new');
    expect(goNew.getAttribute('data-copy-key')).toBe('export.go_new');
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.click(button());
    expect(posts).toEqual([]);
  });

  it('导出按钮从可点到进行中再到下载，aria-live 依次播报', async () => {
    let release: (value: ReturnType<typeof queued>) => void = () => {};
    const gate = new Promise<ReturnType<typeof queued>>((resolve) => {
      release = resolve;
    });
    server.use(
      spaces([{ id: SPACE_A, name: '笔记', entry_count: 1 }]),
      entries([{ title: '有条目' }]),
      http.post('*/api/v1/exports', async ({ request }) => {
        posts.push(await request.json());
        return gate;
      }),
      http.get('*/api/v1/exports/:exportId', () =>
        HttpResponse.json({
          id: EXPORT_ID,
          scope: 'all',
          status: 'succeeded',
          download_url: DOWNLOAD,
          expires_at: '2026-10-29T02:00:00.000Z',
        }),
      ),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('导出');
    fireEvent.click(button());
    await waitFor(() => expect(status.textContent).toBe(t('common.loading')));
    expect(status.getAttribute('data-copy-key')).toBe('common.loading');
    release(queued());
    await waitFor(() => expect(status.textContent).toBe('下载'));
    expect(screen.getByRole('link', { name: '下载' }).getAttribute('href')).toBe(DOWNLOAD);
  });

  it('AC-14-5 当天第 6 次导出被拒绝', async () => {
    server.use(
      spaces([{ id: SPACE_A, name: '笔记', entry_count: 1 }]),
      entries([{ title: '有条目' }]),
      ...exportApi(() =>
        HttpResponse.json(
          {
            code: 'QUOTA_EXCEEDED',
            message: '今日导出次数已用完',
            details: {
              key: 'export_daily',
              limit: 5,
              remaining: 0,
              reset_at: '2026-10-28T16:00:00.000Z',
            },
          },
          { status: 429 },
        ),
      ),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    fireEvent.click(button());
    await waitFor(() => expect(posts).toHaveLength(1));
    const note = await screen.findByText(t('quota.exhausted', { 功能: '导出' }));
    expect(note.getAttribute('data-copy-key')).toBe('quota.exhausted');
    await waitFor(() => expect(button().disabled).toBe(true));
  });

  it('点击下载时链接过期显示 export.link_expired', async () => {
    server.use(
      spaces([{ id: SPACE_A, name: '笔记', entry_count: 1 }]),
      entries([{ title: '有条目' }]),
      ...exportApi(queued),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    fireEvent.click(button());
    const link = await screen.findByRole('link', { name: '下载' });
    nextGetExpires = true;
    fireEvent.click(link);
    const note = await screen.findByText(t('export.link_expired'));
    expect(note.getAttribute('data-copy-key')).toBe('export.link_expired');
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
  });

  it('频控时提示 auth.rate_limited', async () => {
    server.use(
      spaces([{ id: SPACE_A, name: '笔记', entry_count: 1 }]),
      entries([{ title: '有条目' }]),
      ...exportApi(() =>
        HttpResponse.json(
          { code: 'RATE_LIMITED', message: '操作太频繁' },
          { status: 429, headers: { 'Retry-After': '120' } },
        ),
      ),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    fireEvent.click(button());
    const note = await screen.findByText(t('auth.rate_limited', { X: 2 }));
    expect(note.getAttribute('data-copy-key')).toBe('auth.rate_limited');
    await waitFor(() => expect(button().disabled).toBe(true));
  });

  it('AC-16-6 导出成功 warn80 时提示一次 quota.warn80，同日之后不再提示', async () => {
    const first = EXPORT_ID;
    const second = '44444444-4444-4444-8444-444444444444';
    let nextId = first;
    server.use(
      spaces([{ id: SPACE_A, name: '笔记', entry_count: 1 }]),
      entries([{ title: '有条目' }]),
      http.post('*/api/v1/exports', () =>
        HttpResponse.json(
          { id: nextId, scope: 'all', status: 'queued', download_url: null, expires_at: null },
          { status: 202 },
        ),
      ),
      http.get('*/api/v1/exports/:exportId', ({ params }) => {
        const id = String(params.exportId);
        const warn = id === first;
        return HttpResponse.json({
          id,
          scope: 'all',
          status: 'succeeded',
          download_url: DOWNLOAD,
          expires_at: '2026-10-29T02:00:00.000Z',
          quota_remaining: warn ? 1 : 0,
          warn80: warn,
        });
      }),
    );
    renderWithProviders(<ExportPage />);
    await exportReady();
    fireEvent.click(button());
    const note = await screen.findByText(t('quota.warn80', { 功能: '导出', n: 1 }));
    expect(note.getAttribute('data-copy-key')).toBe('quota.warn80');
    expect(document.querySelectorAll('[data-copy-key="quota.warn80"]')).toHaveLength(1);

    nextId = second;
    fireEvent.click(button());
    await waitFor(() => expect(screen.queryByRole('link', { name: '下载' })).toBeNull());
    await screen.findByRole('link', { name: '下载' });
    expect(document.querySelectorAll('[data-copy-key="quota.warn80"]')).toHaveLength(1);
  });
});
