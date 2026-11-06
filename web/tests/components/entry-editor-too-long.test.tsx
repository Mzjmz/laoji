// @vitest-environment jsdom
/** T56-04：EntryEditor 收到服务端条目超长时显示 entry.too_long，草稿不丢。不改 EntryDrawer。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import { AUTOSAVE_MS, draftKey, loadDraft } from '@/lib/knowledge/draft';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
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
  entryId = mockKnowledge.state.entries[0]!.id!;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('EntryEditor 服务端超长', () => {
  it('保存时服务端返回超长，显示 entry.too_long，草稿不丢', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithProviders(<EntryEditor entryId={entryId} />);
    const question = (await screen.findByTestId('question')) as HTMLTextAreaElement;
    const longQ = '问'.repeat(501);
    fireEvent.change(question, { target: { value: longQ } });
    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_MS);
    });
    const key = draftKey('u1', { entryId });
    expect(loadDraft(key)?.fields.question).toBe(longQ);

    await act(async () => {
      fireEvent.click(screen.getByTestId('save'));
    });

    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('entry.too_long');
    expect(alert.textContent).toBe(COPY['entry.too_long']);
    expect((screen.getByTestId('question') as HTMLTextAreaElement).value).toBe(longQ);
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe(
      '星型模型和雪花模型的区别',
    );
    expect(push).not.toHaveBeenCalled();
    expect(entry().version).toBe(1);
    expect(entry().question).toBeUndefined();
    expect(loadDraft(key)?.fields.question).toBe(longQ);
  });
});
