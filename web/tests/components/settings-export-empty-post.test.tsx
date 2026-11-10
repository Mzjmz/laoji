// @vitest-environment jsdom
/**
 * T56-02：MSW POST /exports 与服务端三条校验对齐。
 * 列表非空时 POST 返回 EXPORT_EMPTY，ExportPanel 显示附录 F export.empty，按钮置灰，不轮询。
 * 不改 ExportPanel.tsx。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { exportMockJobCount, resetExportMock } from '@/mocks/export-handlers';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { ExportPanel } from '@/components/settings/ExportPanel';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

/** 与 web/tests/server/export/routes.test.ts 的他人空间相同。 */
const OTHER = '33333333-3333-4333-8333-333333333333';

async function postExport(body: unknown, scenario?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (scenario) headers['x-mock-scenario'] = scenario;
  const res = await fetch('http://localhost/api/v1/exports', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function button() {
  return screen.getByRole('button', { name: '导出' }) as HTMLButtonElement;
}

describe('MSW POST /exports 与 routes.test.ts:85-99 一致', () => {
  beforeEach(() => {
    resetExportMock();
    mockKnowledge.reset();
  });

  it('有条目时仍 202；缺 space_id 422；他人空间 404；空库 EXPORT_EMPTY 且不建任务', async () => {
    const own = mockKnowledge.state.spaces[0]?.id ?? '';
    expect(own).not.toBe('');
    const ok = await postExport({ scope: 'all' });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ status: 'queued', scope: 'all', download_url: null });
    const mine = await postExport({ scope: 'space', space_id: own });
    expect(mine.status).toBe(202);
    expect(exportMockJobCount()).toBe(2);
    resetExportMock();

    const missing = await postExport({ scope: 'space' });
    expect(missing).toMatchObject({
      status: 422,
      body: { code: 'VALIDATION_ERROR', details: { field: 'space_id', reason: 'required' } },
    });
    const blank = await postExport({ scope: 'space', space_id: '   ' });
    expect(blank).toMatchObject({
      status: 422,
      body: { code: 'VALIDATION_ERROR', details: { field: 'space_id', reason: 'required' } },
    });
    const nope = await postExport({ scope: 'space', space_id: OTHER });
    expect(nope).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    for (const entry of mockKnowledge.state.entries) entry.deleted = true;
    const empty = await postExport({ scope: 'all' });
    expect(empty).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
    const emptySpace = await postExport({ scope: 'space', space_id: own });
    expect(emptySpace).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
    expect(exportMockJobCount()).toBe(0);
  });

  it('export_empty_post 在列表非空时仍返回 422 EXPORT_EMPTY，不建任务', async () => {
    expect(mockKnowledge.state.entries.some((entry) => !entry.deleted)).toBe(true);
    const forced = await postExport({ scope: 'all' }, 'export_empty_post');
    expect(forced).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
    const viaEmpty = await postExport({ scope: 'all' }, 'export_empty');
    expect(viaEmpty).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
    expect(exportMockJobCount()).toBe(0);
  });
});

describe('列表非空时 POST EXPORT_EMPTY', () => {
  const posts: unknown[] = [];
  const polls: string[] = [];

  beforeEach(() => {
    posts.length = 0;
    polls.length = 0;
    localStorage.clear();
    resetExportMock();
    mockKnowledge.reset();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('AC-14-3 列表非空且 POST 返回 EXPORT_EMPTY 时显示 export.empty，按钮置灰，不轮询', async () => {
    server.use(
      http.post('*/api/v1/exports', async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json(
          { code: 'EXPORT_EMPTY', message: 'EXPORT_EMPTY', details: {}, request_id: 'mock' },
          { status: 422 },
        );
      }),
      http.get('*/api/v1/exports/:exportId', ({ request }) => {
        polls.push(new URL(request.url).pathname);
        return HttpResponse.json({
          id: OTHER,
          scope: 'all',
          status: 'generating',
          download_url: null,
          expires_at: null,
        });
      }),
    );
    renderWithProviders(<ExportPanel />);
    await screen.findByRole('heading', { name: '数据导出' });
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(document.querySelector('[data-copy-key="export.empty"]')).toBeNull();
    fireEvent.click(button());
    const note = await screen.findByText(t('export.empty'));
    expect(note.getAttribute('data-copy-key')).toBe('export.empty');
    await waitFor(() => expect(button().disabled).toBe(true));
    expect(posts).toEqual([{ scope: 'all' }]);
    expect(screen.queryByRole('link', { name: '下载' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(polls).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(polls).toEqual([]);
    fireEvent.click(button());
    expect(posts).toEqual([{ scope: 'all' }]);
  });
});
