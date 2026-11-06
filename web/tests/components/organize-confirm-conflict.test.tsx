// @vitest-environment jsdom
/** T58-01：再次确认 409 already_confirmed 显示 common.error，且不重复入库。不改组件。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const st = mockKnowledge.state;
const alive = () => st.entries.filter((e) => !e.deleted);

beforeEach(() => {
  search = new URLSearchParams();
  mockKnowledge.reset();
  server.use(...knowledgeHandlers);
});
afterEach(() => cleanup());

const paste = (text: string) =>
  fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: text } });
const clickAct = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};

const organizeToCompare = async (text: string) => {
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
  fireEvent.click(await screen.findByTestId('open-drawer'));
  await screen.findByTestId('drawer-text');
  const categoryId = search.get('cat');
  if (categoryId) {
    await waitFor(() =>
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(categoryId),
    );
  }
  paste(text);
  await clickAct('organize');
  await screen.findByTestId('organize-items');
};

describe('整理再次确认', () => {
  it('409 already_confirmed 显示 common.error，条目数不变', async () => {
    search = new URLSearchParams({ cat: st.categories[0]!.id! });
    const before = alive().length;
    await organizeToCompare('甲\n说明');
    const task = [...st.tasks.values()].at(-1);
    if (!task) throw new Error('missing task');
    task.confirmed = true;
    await clickAct('confirm-organize');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(COPY['common.error']);
    expect(alive()).toHaveLength(before);
  });

  it.fails('DEFECT: 未选分类时确认入库仍可点', async () => {
    await organizeToCompare('甲\n说明');
    const button = screen.getByTestId('confirm-organize') as HTMLButtonElement;
    // DEFECT: OrganizeCompare 只按勾选条数启用确认。未选分类时服务端要求 category_id。不改组件。
    expect(button.disabled).toBe(true);
  });
});
