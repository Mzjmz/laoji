// @vitest-environment jsdom
/** T47-02：旧版本草稿恢复走 entry.version_conflict，不覆盖服务端，不出现 stale-text。 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import { draftKey, loadDraft } from '@/lib/knowledge/draft';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const EDITOR = path.resolve(
  __dirname,
  '../../src/app/knowledge/entries/_components/EntryEditor.tsx',
);
const HOOK = path.resolve(
  __dirname,
  '../../src/app/knowledge/entries/_components/use-entry-editor.ts',
);

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const SERVER_TITLE = '星型模型和雪花模型的区别';
let patches = 0;
let entryId = '';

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
});

const seedDraft = (title: string, baseVersion: number | null) => {
  const key = draftKey('u1', { entryId });
  localStorage.setItem(
    key,
    JSON.stringify({ fields: { title }, baseVersion, savedAt: Date.now() }),
  );
  return key;
};

const openEditor = async () => {
  renderWithProviders(<EntryEditor entryId={entryId} />);
  return (await screen.findByTestId('title')) as HTMLInputElement;
};

describe('T47-02 旧草稿恢复', () => {
  it('baseVersion 更旧：红字 entry.version_conflict 与刷新，不发 PATCH，草稿仍在', async () => {
    const key = seedDraft('旧草稿', 1);
    mockKnowledge.bumpVersion(entryId);
    const title = await openEditor();
    fireEvent.click(await screen.findByText('恢复草稿'));

    const banner = screen.getByTestId('version-conflict');
    const alert = banner.querySelector('[data-copy-key="entry.version_conflict"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toBe(COPY['entry.version_conflict']);
    expect(alert?.className).toContain('text-pink-deep');
    expect(screen.getByRole('button', { name: '刷新' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('stale-text')).toBeNull();
    expect(document.body.textContent).not.toContain('服务端已有更新');
    expect(document.body.textContent).not.toContain('继续将覆盖');
    expect(title.value).toBe(SERVER_TITLE);
    expect(patches).toBe(0);
    expect(push).not.toHaveBeenCalled();
    expect(loadDraft(key)?.fields.title).toBe('旧草稿');
    expect(loadDraft(key)?.baseVersion).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    });
    expect(screen.queryByTestId('version-conflict')).toBeNull();
    const resumed = screen.getByTestId('title') as HTMLInputElement;
    expect(resumed.disabled).toBe(false);
    expect(resumed.value).toBe(SERVER_TITLE);
    fireEvent.change(resumed, { target: { value: '刷新后接着改' } });
    expect(resumed.value).toBe('刷新后接着改');
    expect(patches).toBe(0);
    expect(loadDraft(key)?.fields.title).toBe('旧草稿');
    expect(mockKnowledge.state.entries.find((e) => e.id === entryId)?.title).toBe(SERVER_TITLE);
    expect(mockKnowledge.state.entries.find((e) => e.id === entryId)?.version).toBe(2);
  });

  it('baseVersion 与服务端一致：直接恢复进编辑区，不出现冲突，不发 PATCH', async () => {
    const key = seedDraft('同版本草稿', 1);
    await openEditor();
    fireEvent.click(await screen.findByText('恢复草稿'));
    expect(screen.queryByTestId('version-conflict')).toBeNull();
    expect(screen.queryByTestId('stale-text')).toBeNull();
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe('同版本草稿');
    expect(patches).toBe(0);
    expect(loadDraft(key)?.fields.title).toBe('同版本草稿');
  });

  it('静态：stale-text 与覆盖确认不再出现在编辑源码里', () => {
    const editor = fs.readFileSync(EDITOR, 'utf8');
    const hook = fs.readFileSync(HOOK, 'utf8');
    expect(editor).not.toContain('stale-text');
    expect(editor).not.toContain('stale-confirm');
    expect(editor).not.toContain('服务端已有更新');
    expect(editor).not.toContain('继续将覆盖');
    expect(hook).not.toContain('staleConfirm');
    expect(hook).not.toContain('confirmStale');
    expect(hook).not.toContain('cancelStale');
  });
});
