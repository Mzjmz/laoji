// @vitest-environment jsdom
/**
 * FX89-01：导出任务 id 记在 laoji:export-job:<userId>。
 * 重挂载后 GET 同一个 id，不重新 POST。410/404/403 清 key。断网显示 common.error。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { ExportPanel } from '@/components/settings/ExportPanel';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

const USER = 'u1';
const KEY = `laoji:export-job:${USER}`;
const SPACE = '11111111-1111-4111-8111-111111111111';
const JOB = '33333333-3333-4333-8333-333333333333';
const DOWNLOAD = 'https://example.invalid/export.zip';

const posts: unknown[] = [];

function me() {
  return http.get('*/api/v1/me', () =>
    HttpResponse.json({ id: USER, email: 'demo@example.com', nickname: '老己', onboarded: true }),
  );
}

function ready() {
  return [
    me(),
    http.get('*/api/v1/spaces', () =>
      HttpResponse.json([{ id: SPACE, name: '笔记', entry_count: 1 }]),
    ),
    http.get('*/api/v1/entries', () =>
      HttpResponse.json({ items: [{ title: '有条目' }], next_cursor: null }),
    ),
  ];
}

function jobBody(status: string, download: string | null = null) {
  return {
    id: JOB,
    scope: 'all',
    status,
    download_url: download,
    expires_at: status === 'succeeded' ? '2026-10-29T02:00:00.000Z' : null,
  };
}

function button() {
  return screen.getByRole('button', { name: '导出' }) as HTMLButtonElement;
}

beforeEach(() => {
  posts.length = 0;
  localStorage.clear();
  vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('导出任务刷新后还在', () => {
  it('写入 id 后重挂载仍 GET 同一 id，并继续轮询，不 POST', async () => {
    const polls: string[] = [];
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.post('*/api/v1/exports', async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json(jobBody('queued'), { status: 202 });
      }),
      http.get('*/api/v1/exports/:exportId', ({ params }) => {
        polls.push(String(params.exportId));
        const status = polls.length > 1 ? 'generating' : 'queued';
        return HttpResponse.json(jobBody(status));
      }),
    );
    renderWithProviders(<ExportPanel />);
    await waitFor(() => expect(polls.length).toBeGreaterThanOrEqual(1));
    expect(polls.every((id) => id === JOB)).toBe(true);
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(t('common.loading'));
      expect(button().getAttribute('aria-busy')).toBe('true');
    });
    const seen = polls.length;
    await waitFor(() => expect(polls.length).toBeGreaterThan(seen), { timeout: 3000 });
    expect(posts).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe(JOB);
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
  });

  it('succeeded 后重挂仍有下载，GET 用的是保存的 id', async () => {
    const polls: string[] = [];
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.post('*/api/v1/exports', () => {
        throw new Error('refresh must not post');
      }),
      http.get('*/api/v1/exports/:exportId', ({ params }) => {
        polls.push(String(params.exportId));
        return HttpResponse.json(jobBody('succeeded', DOWNLOAD));
      }),
    );
    renderWithProviders(<ExportPanel />);
    const link = await screen.findByRole('link', { name: '下载' });
    expect(link.getAttribute('href')).toBe(DOWNLOAD);
    expect(polls.length).toBeGreaterThan(0);
    expect(polls.every((id) => id === JOB)).toBe(true);
    expect(localStorage.getItem(KEY)).toBe(JOB);
    expect(posts).toEqual([]);
  });

  it('failed 后重挂显示 common.error，key 还在', async () => {
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.get('*/api/v1/exports/:exportId', () => HttpResponse.json(jobBody('failed'))),
    );
    renderWithProviders(<ExportPanel />);
    const note = await screen.findByText(t('common.error'));
    expect(note.getAttribute('data-copy-key')).toBe('common.error');
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
    expect(localStorage.getItem(KEY)).toBe(JOB);
  });

  it.each([
    [410, 'GONE', { reason: 'expired' }, 'export.link_expired'],
    [404, 'NOT_FOUND', {}, 'common.not_found'],
    [403, 'FORBIDDEN', {}, 'common.not_found'],
  ] as const)('GET %s 清掉 key，显示 %s，再导出才 POST', async (status, code, details, copyKey) => {
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.get('*/api/v1/exports/:exportId', () =>
        HttpResponse.json({ code, message: code, details, request_id: 'mock' }, { status }),
      ),
      http.post('*/api/v1/exports', async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json(
          { id: '44444444-4444-4444-8444-444444444444', scope: 'all', status: 'queued' },
          { status: 202 },
        );
      }),
    );
    renderWithProviders(<ExportPanel />);
    const note = await screen.findByText(t(copyKey));
    expect(note.getAttribute('data-copy-key')).toBe(copyKey);
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    expect(posts).toEqual([]);
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(posts).toEqual([{ scope: 'all' }]));
  });

  it('GET 断网显示 common.error，key 还在，恢复后继续轮询', async () => {
    let online = false;
    const polls: string[] = [];
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.get('*/api/v1/exports/:exportId', ({ params }) => {
        polls.push(String(params.exportId));
        if (!online) return HttpResponse.error();
        return HttpResponse.json(jobBody('generating'));
      }),
    );
    renderWithProviders(<ExportPanel />);
    const note = await screen.findByText(t('common.error'));
    expect(note.getAttribute('data-copy-key')).toBe('common.error');
    expect(localStorage.getItem(KEY)).toBe(JOB);
    expect(polls.every((id) => id === JOB)).toBe(true);
    const failedPolls = polls.length;
    online = true;
    await waitFor(
      () => {
        expect(polls.length).toBeGreaterThan(failedPolls);
        expect(screen.queryByText(t('common.error'))).toBeNull();
      },
      { timeout: 3000 },
    );
    expect(screen.getByRole('status').textContent).toBe(t('common.loading'));
    expect(localStorage.getItem(KEY)).toBe(JOB);
  });

  it('POST 抛 TypeError 显示 common.error', async () => {
    server.use(
      ...ready(),
      http.post('*/api/v1/exports', () => HttpResponse.error()),
    );
    renderWithProviders(<ExportPanel />);
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    const note = await screen.findByText(t('common.error'));
    expect(note.getAttribute('data-copy-key')).toBe('common.error');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
  });

  it('下载抛 TypeError 显示 common.error，key 还在', async () => {
    let fail = false;
    localStorage.setItem(KEY, JOB);
    server.use(
      ...ready(),
      http.get('*/api/v1/exports/:exportId', () => {
        if (fail) return HttpResponse.error();
        return HttpResponse.json(jobBody('succeeded', DOWNLOAD));
      }),
    );
    renderWithProviders(<ExportPanel />);
    const link = await screen.findByRole('link', { name: '下载' });
    fail = true;
    fireEvent.click(link);
    const note = await screen.findByText(t('common.error'));
    expect(note.getAttribute('data-copy-key')).toBe('common.error');
    expect(screen.queryByRole('link', { name: '下载' })).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBe(JOB);
    expect(window.open).not.toHaveBeenCalled();
  });
});
