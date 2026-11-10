// @vitest-environment jsdom
/** T88-01：刷新后恢复步骤。大纲下一步不 POST /outline。别人的项目 404/403 则新建。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PptPanel } from '@/components/ppt/PptPanel';
import { createConversation } from '@/lib/chat/api';
import type { PptProject } from '@/lib/ppt/api';
import { pptProjectStorageKey } from '@/lib/ppt/restore';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { err, MOCK_BASE } from '@/mocks/utils';
import { renderWithProviders } from './render-with-providers';

const USER = 'user-a';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const FOREIGN = '22222222-2222-4222-8222-222222222222';
const EDITED = [
  { title: '改过的标题', points: ['要点一', '要点二'] },
  { title: '第二页', points: ['要点一', '要点二'] },
  { title: '第三页', points: ['要点一', '要点二'] },
];

let convId = '';

const creates = () =>
  mockPpt.calls.filter((call) => call.method === 'POST' && call.path === '/ppt/projects');

function row(patch: Partial<PptProject> = {}): PptProject {
  return {
    id: PROJECT,
    conversation_id: convId,
    step: 'scope',
    scope: {
      book_title: '虚构书稿',
      audience: '读书笔记',
      pages: 8,
      focus_chapters: ['第1章'],
    },
    template_id: 'candy_purple',
    status: 'draft',
    stale_flags: {},
    file_expires_at: null,
    download_url_expires_at: null,
    error: null,
    ...patch,
  };
}

function hold(project: PptProject) {
  server.use(
    http.get(`${MOCK_BASE}/ppt/projects/:projectId`, ({ params }) =>
      String(params.projectId) === project.id ? HttpResponse.json(project) : err(404, 'NOT_FOUND'),
    ),
  );
}

function remember(id = PROJECT) {
  localStorage.setItem(pptProjectStorageKey(USER, convId), id);
}

async function shown(projectId = PROJECT, pollMs?: number) {
  renderWithProviders(<PptPanel conversationId={convId} bookTitle="虚构书稿" pollMs={pollMs} />);
  await waitFor(() =>
    expect(screen.getByTestId('ppt-panel').getAttribute('data-project')).toBe(projectId),
  );
  return screen.getByTestId('ppt-panel');
}

beforeEach(async () => {
  localStorage.clear();
  mockPpt.reset();
  const created = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  convId = created.id ?? '';
  server.use(
    ...pptHandlers,
    http.get(`${MOCK_BASE}/me`, () =>
      HttpResponse.json({ id: USER, email: 'a@example.com', onboarded: true }),
    ),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  mockPpt.reset();
});

describe('PPT 刷新恢复', () => {
  it('step=scope 恢复已确认的范围', async () => {
    hold(row({ step: 'scope' }));
    remember();
    const root = await shown();
    expect(await within(root).findByText('已确认')).toBeTruthy();
    expect(root.getAttribute('data-step')).toBe('1');
    expect(within(root).getByRole('button', { name: '第1章' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(
      (within(root).getByRole('radio', { name: '读书笔记' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('step=template 恢复已选模板', async () => {
    hold(row({ step: 'template', template_id: 'ink_wash', outline: EDITED }));
    remember();
    const root = await shown();
    await waitFor(() => expect(root.getAttribute('data-step')).toBe('3'));
    expect(
      (within(root).getByRole('radio', { name: '水墨雅致' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('step=outline 恢复已编辑大纲，下一步不 POST /outline', async () => {
    const project = row({ step: 'outline', outline: EDITED });
    let outlinePosts = 0;
    server.use(
      http.get(`${MOCK_BASE}/ppt/projects/:projectId`, () => HttpResponse.json(project)),
      http.post(`${MOCK_BASE}/ppt/projects/:projectId/outline`, () => {
        outlinePosts += 1;
        return HttpResponse.json(project);
      }),
      http.patch(`${MOCK_BASE}/ppt/projects/:projectId`, async ({ request }) => {
        const body = (await request.json()) as { step?: string };
        return HttpResponse.json({ ...project, step: body.step ?? project.step });
      }),
    );
    remember();
    const root = await shown();
    await waitFor(() => expect(root.getAttribute('data-step')).toBe('2'));
    const title = within(root).getByRole('textbox', { name: '第1页标题' }) as HTMLInputElement;
    expect(title.value).toBe('改过的标题');
    fireEvent.click(within(root).getByRole('button', { name: '下一步：选模板' }));
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('3'),
    );
    expect(outlinePosts).toBe(0);
  });

  it('generating 停在生成步并继续轮询', async () => {
    let gets = 0;
    const project = row({
      step: 'template',
      status: 'generating',
      template_id: 'ink_wash',
      outline: EDITED,
    });
    server.use(
      http.get(`${MOCK_BASE}/ppt/projects/:projectId`, () => {
        gets += 1;
        return HttpResponse.json(project);
      }),
    );
    remember();
    const root = await shown(PROJECT, 30);
    await waitFor(() => expect(root.getAttribute('data-step')).toBe('4'));
    expect(screen.getByRole('progressbar', { name: '生成中' })).toBeTruthy();
    expect(screen.getByTestId('ppt-generate-step').getAttribute('data-status')).toBe('generating');
    const seen = gets;
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(seen + 2));
  });

  it('failed 停在生成步并显示 ppt.failed 与重新生成', async () => {
    hold(row({ step: 'template', status: 'failed', outline: EDITED, error: 'ppt.failed' }));
    remember();
    const root = await shown();
    await waitFor(() => expect(root.getAttribute('data-step')).toBe('4'));
    expect(screen.getByRole('alert').getAttribute('data-copy-key')).toBe('ppt.failed');
    expect(within(root).getByRole('button', { name: '重新生成' })).toBeTruthy();
  });

  it('succeeded 恢复完成页，大纲还在', async () => {
    hold(
      row({
        step: 'generate',
        status: 'succeeded',
        template_id: 'ink_wash',
        outline: EDITED,
      }),
    );
    remember();
    const root = await shown();
    expect(await screen.findByRole('region', { name: 'PPT 已生成' })).toBeTruthy();
    expect(root.getAttribute('data-step')).toBe('4');
    fireEvent.click(within(root).getByRole('button', { name: '2 大纲' }));
    const title = (await within(root).findByRole('textbox', {
      name: '第1页标题',
    })) as HTMLInputElement;
    expect(title.value).toBe('改过的标题');
  });

  it.each([404, 403] as const)('别人的项目 %s 时清掉 key 并新建', async (status) => {
    const otherKey = pptProjectStorageKey('someone-else', convId);
    localStorage.setItem(otherKey, FOREIGN);
    remember(FOREIGN);
    server.use(
      http.get(`${MOCK_BASE}/ppt/projects/:projectId`, () =>
        err(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND'),
      ),
    );
    renderWithProviders(<PptPanel conversationId={convId} bookTitle="虚构书稿" />);
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-project')).toBeTruthy(),
    );
    const id = screen.getByTestId('ppt-panel').getAttribute('data-project');
    expect(id).not.toBe(FOREIGN);
    expect(localStorage.getItem(pptProjectStorageKey(USER, convId))).toBe(id);
    expect(localStorage.getItem(otherKey)).toBe(FOREIGN);
    expect(creates()).toHaveLength(1);
  });

  it('同一阅读会话再次打开沿用 localStorage 里的项目', async () => {
    const first = renderWithProviders(<PptPanel conversationId={convId} bookTitle="虚构书稿" />);
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-project')).toBeTruthy(),
    );
    const id = screen.getByTestId('ppt-panel').getAttribute('data-project');
    expect(localStorage.getItem(pptProjectStorageKey(USER, convId))).toBe(id);
    first.unmount();
    renderWithProviders(<PptPanel conversationId={convId} bookTitle="虚构书稿" />);
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-project')).toBe(id),
    );
    expect(creates()).toHaveLength(1);
  });
});
