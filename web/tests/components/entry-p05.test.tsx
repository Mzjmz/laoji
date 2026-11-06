// @vitest-environment jsdom
/** FE-3 P05 详情 / 编辑：AC-05-1、AC-05-4（S10 + 草稿恢复 + 自动保存不加 version）、S41 版本冲突、S11 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { AUTOSAVE_MS, draftKey, loadDraft } from '@/lib/knowledge/draft';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
let patches = 0;
let entryId = '';
const entry = () => mockKnowledge.state.entries.find((e) => e.id === entryId)!;

beforeEach(() => {
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  localStorage.clear();
  push.mockReset();
  patches = 0;
  entryId = mockKnowledge.state.entries[0]!.id!;
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'PATCH') patches += 1;
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  vi.useRealTimers();
});

const openEditor = async () => {
  renderWithProviders(<EntryEditor entryId={entryId} />);
  return (await screen.findByTestId('title')) as HTMLInputElement;
};

describe('FE-3 P05 详情', () => {
  it('显示全文、所属与来源；S11 向量完成前显示索引中（AC-06-5 前半）', async () => {
    renderWithProviders(<EntryDetail entryId={entryId} />);
    expect((await screen.findByTestId('detail-content')).textContent).toContain('雪花模型');
    const hint = screen.getByTestId('index-hint');
    expect(hint.getAttribute('data-copy-key')).toBe('entry.embedding_pending');
    expect(hint.textContent).toBe(COPY['entry.embedding_pending']);
    await waitFor(() => expect(document.body.textContent).toContain('数据开发 / 数据建模'));
  });
  it('条目不存在显示 common.not_found', async () => {
    renderWithProviders(<EntryDetail entryId="00000000-0000-4000-8000-999999999999" />);
    expect(await screen.findByText('这条内容找不到了，可能已经被删除')).toBeTruthy();
  });
});

describe('FE-3 P05 编辑', () => {
  it('AC-05-1 标题为空：保存不可用并提示必填', async () => {
    const title = await openEditor();
    fireEvent.change(title, { target: { value: '   ' } });
    expect((screen.getByTestId('save') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('title-required').textContent).toBe('标题必填');
    expect(title.getAttribute('aria-invalid')).toBe('true');
  });

  it('AC-05-4 自动保存只写 localStorage，不发 PATCH、不加 version', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const title = await openEditor();
    fireEvent.change(title, { target: { value: '改过的标题' } });
    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_MS);
    });
    expect(screen.getByTestId('autosave').textContent).toMatch(/草稿已自动保存 \d\d:\d\d/);
    expect(loadDraft(draftKey('u1', { entryId }))?.fields.title).toBe('改过的标题');
    expect(patches).toBe(0);
    expect(entry().version).toBe(1);
  });

  it('AC-05-4 有未保存修改离开弹 S10；离开后再打开可恢复草稿', async () => {
    const title = await openEditor();
    fireEvent.change(title, { target: { value: '没保存的修改' } });
    fireEvent.click(screen.getByTestId('cancel'));
    expect(screen.getByRole('dialog').textContent).toContain('离开后修改不会保存');
    fireEvent.click(screen.getByTestId('leave-cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cancel'));
    fireEvent.click(screen.getByTestId('leave-confirm'));
    expect(push).toHaveBeenCalledWith(`/knowledge/entries/${entryId}`);
    cleanup();
    const t2 = await openEditor();
    expect(t2.value).toBe('星型模型和雪花模型的区别');
    const restore = await screen.findByRole('button', { name: t('entry.draft_overwrite_title') });
    expect(restore.getAttribute('data-copy-key')).toBe('entry.draft_overwrite_title');
    expect(restore.textContent).toBe('恢复草稿');
    fireEvent.click(restore);
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe('没保存的修改');
    expect(patches).toBe(0);
  });

  it('无改动直接离开不弹窗', async () => {
    await openEditor();
    fireEvent.click(screen.getByTestId('cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(push).toHaveBeenCalled();
  });

  it('保存：带 version，成功后清草稿并回详情', async () => {
    const title = await openEditor();
    fireEvent.change(title, { target: { value: '新标题' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('save'));
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/knowledge/entries/${entryId}`));
    expect([entry().title, entry().version]).toEqual(['新标题', 2]);
    expect(loadDraft(draftKey('u1', { entryId }))).toBeNull();
  });

  it('S41 版本冲突：顶部红字 + 刷新，草稿保留；刷新后可恢复', async () => {
    const title = await openEditor();
    fireEvent.change(title, { target: { value: '我的版本' } });
    mockKnowledge.bumpVersion(entryId);
    await act(async () => {
      fireEvent.click(screen.getByTestId('save'));
    });
    const banner = await screen.findByTestId('version-conflict');
    expect(banner.querySelector('[data-copy-key="entry.version_conflict"]')).not.toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(loadDraft(draftKey('u1', { entryId }))?.fields.title).toBe('我的版本');
    await act(async () => {
      fireEvent.click(screen.getByText('刷新'));
    });
    await screen.findByTestId('draft-restore');
    expect(screen.queryByTestId('version-conflict')).toBeNull();
    const resumed = screen.getByTestId('title') as HTMLInputElement;
    expect(resumed.disabled).toBe(false);
    fireEvent.change(resumed, { target: { value: '刷新后接着改' } });
    expect(resumed.value).toBe('刷新后接着改');
    expect(entry().title).toBe('星型模型和雪花模型的区别');
    expect(entry().version).toBe(2);
    expect(loadDraft(draftKey('u1', { entryId }))?.fields.title).toBe('我的版本');
  });
  it('草稿版本比服务端旧：显示版本冲突，保留草稿、不提交', async () => {
    const k = draftKey('u1', { entryId });
    localStorage.setItem(
      k,
      JSON.stringify({ fields: { title: '旧草稿' }, baseVersion: 1, savedAt: Date.now() }),
    );
    mockKnowledge.bumpVersion(entryId);
    await openEditor();
    fireEvent.click(await screen.findByText('恢复草稿'));
    const banner = screen.getByTestId('version-conflict');
    expect(banner.querySelector('[data-copy-key="entry.version_conflict"]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe(
      '星型模型和雪花模型的区别',
    );
    expect(loadDraft(k)?.fields.title).toBe('旧草稿');
    expect(patches).toBe(0);
  });

  it('草稿版本与服务端一致：直接恢复，不弹覆盖确认', async () => {
    const k = draftKey('u1', { entryId });
    localStorage.setItem(
      k,
      JSON.stringify({ fields: { title: '同版本草稿' }, baseVersion: 1, savedAt: Date.now() }),
    );
    await openEditor();
    fireEvent.click(await screen.findByText('恢复草稿'));
    expect(screen.queryByTestId('stale-text')).toBeNull();
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe('同版本草稿');
  });
});

const setEmbedding = (status: 'pending' | 'done' | 'failed') => {
  const row = mockKnowledge.state.entries.find((e) => e.id === entryId);
  if (!row) throw new Error('missing entry');
  row.embedding_status = status;
};

const renderList = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

describe('Q7-05 向量状态徽章', () => {
  it('详情 pending：未完成显示 entry.embedding_pending', async () => {
    setEmbedding('pending');
    renderWithProviders(<EntryDetail entryId={entryId} />);
    const badge = await screen.findByTestId('index-hint');
    expect(badge.getAttribute('data-copy-key')).toBe('entry.embedding_pending');
    expect(badge.textContent).toBe(COPY['entry.embedding_pending']);
  });

  it('详情 ready：向量已完成不显示徽章', async () => {
    setEmbedding('done');
    renderWithProviders(<EntryDetail entryId={entryId} />);
    await screen.findByTestId('detail-content');
    expect(screen.queryByTestId('index-hint')).toBeNull();
    expect(document.querySelector('[data-copy-key="entry.embedding_pending"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="entry.embedding_failed"]')).toBeNull();
  });

  it('详情 failed：失败显示 entry.embedding_failed', async () => {
    setEmbedding('failed');
    renderWithProviders(<EntryDetail entryId={entryId} />);
    const badge = await screen.findByTestId('index-hint');
    expect(badge.getAttribute('data-copy-key')).toBe('entry.embedding_failed');
    expect(badge.textContent).toBe(COPY['entry.embedding_failed']);
  });

  it('列表 pending：未完成显示 entry.embedding_pending', async () => {
    setEmbedding('pending');
    renderList();
    const card = await screen.findByTestId('entry-card');
    const badge = within(card).getByTestId('index-hint');
    expect(badge.getAttribute('data-copy-key')).toBe('entry.embedding_pending');
    expect(badge.textContent).toBe(COPY['entry.embedding_pending']);
  });

  it('列表 ready：向量已完成不显示徽章', async () => {
    setEmbedding('done');
    renderList();
    const card = await screen.findByTestId('entry-card');
    expect(within(card).queryByTestId('index-hint')).toBeNull();
    expect(card.querySelector('[data-copy-key="entry.embedding_pending"]')).toBeNull();
    expect(card.querySelector('[data-copy-key="entry.embedding_failed"]')).toBeNull();
  });

  it('列表 failed：失败显示 entry.embedding_failed', async () => {
    setEmbedding('failed');
    renderList();
    const card = await screen.findByTestId('entry-card');
    const badge = within(card).getByTestId('index-hint');
    expect(badge.getAttribute('data-copy-key')).toBe('entry.embedding_failed');
    expect(badge.textContent).toBe(COPY['entry.embedding_failed']);
  });
});
