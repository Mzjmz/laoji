// @vitest-environment jsdom
/** Q13-03 P05 删除：二次确认、DELETE /entries/{id}、common.not_found、common.error。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { err } from '@/mocks/utils';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn(), refresh: () => {} }),
}));
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const TITLE = '星型模型和雪花模型的区别';
let entryId = '';
const deletes: string[] = [];

beforeEach(() => {
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  localStorage.clear();
  push.mockReset();
  deletes.length = 0;
  entryId = mockKnowledge.state.entries[0]!.id!;
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'DELETE') deletes.push(request.url);
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

const row = () => mockKnowledge.state.entries.find((e) => e.id === entryId);

async function openDialog() {
  renderWithProviders(<EntryDetail entryId={entryId} />);
  fireEvent.click(await screen.findByTestId('delete-entry'));
  return screen.getByRole('dialog');
}

describe('Q13-03 P05 删除条目', () => {
  it('P05 page spec delete：确认框只有条目标题和「删除」「取消」', async () => {
    const dialog = await openDialog();
    expect(within(dialog).getByRole('heading', { name: TITLE })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '删除' })).toBeTruthy();
    const extra = (dialog.textContent ?? '')
      .replace(TITLE, '')
      .replace('取消', '')
      .replace('删除', '');
    expect(extra.trim()).toBe('');
    expect(deletes).toEqual([]);
  });

  it('P05 page spec delete：取消不发请求', async () => {
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deletes).toEqual([]);
    expect(row()?.deleted).not.toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('P05 page spec delete：确认后 DELETE /entries/{id}，回到列表且条目消失', async () => {
    renderWithProviders(
      <KnowledgeShell>
        <EntryDetail entryId={entryId} />
        <EntryList />
      </KnowledgeShell>,
    );
    await screen.findByTestId('delete-entry');
    expect(await screen.findByTestId('entry-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('delete-entry'));
    fireEvent.click(within(screen.getByRole('dialog')).getByTestId('delete-entry-confirm'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/knowledge'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain(`/entries/${entryId}`);
    expect(row()?.deleted).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('entry-card')).toBeNull());
    const empty = screen.getByText('当前分类还没有条目');
    expect(empty.getAttribute('data-copy-key')).toBe('category.empty_all');
  });

  it('appendix F common.not_found：删除返回 404 显示 common.not_found', async () => {
    server.use(http.delete('*/api/v1/entries/:entryId', () => err(404, 'NOT_FOUND')));
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByTestId('delete-entry-confirm'));
    const note = await screen.findByText(t('common.not_found'));
    expect(note.getAttribute('data-copy-key')).toBe('common.not_found');
    expect(note.textContent).toBe('这条内容找不到了，可能已经被删除');
    expect(push).not.toHaveBeenCalled();
    expect(row()?.deleted).not.toBe(true);
    expect(deletes).toHaveLength(1);
  });

  it('appendix F common.error：删除失败显示 common.error', async () => {
    server.use(http.delete('*/api/v1/entries/:entryId', () => err(500, 'INTERNAL_ERROR')));
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByTestId('delete-entry-confirm'));
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('common.error');
    expect(toast.textContent).toBe(t('common.error'));
    expect(toast.textContent).toBe('出了点问题，请稍后再试');
    expect(push).not.toHaveBeenCalled();
    expect(row()?.deleted).not.toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
