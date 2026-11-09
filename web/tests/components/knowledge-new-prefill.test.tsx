// @vitest-environment jsdom
/** AC-09-8：/knowledge/new 打开录入抽屉，并按查询串预填空间和分类。 */
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import { CARD_KEY } from '@/components/prep/model';
import * as k from '@/lib/knowledge/api';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge/new',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const JOB = '00000000-0000-4000-8000-0000000000c1';
const ITEM = '00000000-0000-4000-8000-0000000000d1';

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  search = new URLSearchParams();
  sessionStorage.clear();
});
afterEach(() => cleanup());

function renderNew() {
  return renderWithProviders(
    <KnowledgeShell>
      <KnowledgeNewPage />
    </KnowledgeShell>,
  );
}

describe('AC-09-8 /knowledge/new 预填录入抽屉', () => {
  it('AC-09-8 带 space_id、category_id、job_card_id、checklist_item_id 打开时抽屉可见且空间和分类已选', async () => {
    search = new URLSearchParams({
      space_id: PREP_SPACE_ID,
      category_id: PREP_CATEGORY_ID,
      job_card_id: JOB,
      checklist_item_id: ITEM,
    });
    renderNew();
    expect(await screen.findByRole('dialog', { name: '录入' })).toBeTruthy();
    await waitFor(() => {
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).toBe(PREP_SPACE_ID);
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(
        PREP_CATEGORY_ID,
      );
    });
    expect(
      (screen.getByTestId('drawer-category') as HTMLSelectElement).selectedOptions[0]?.text,
    ).toBe('数据建模');
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByTestId('drawer-title') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('dialog', { name: '录入' }).textContent ?? '').not.toContain(JOB);
    expect(screen.getByRole('dialog', { name: '录入' }).textContent ?? '').not.toContain(ITEM);
    expect(sessionStorage.getItem(CARD_KEY)).toBe(JOB);
    const back = screen.getByTestId('prep-return');
    expect(back.getAttribute('href')).toContain(`job_card_id=${JOB}`);
    expect(back.getAttribute('href')).toContain(`checklist_item_id=${ITEM}`);
    expect(back.textContent).toBe('面试准备');
    fireEvent.click(screen.getByTestId('dialog-overlay'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '录入' })).toBeNull());
  });

  it('查询串里的另一空间和分类盖过默认的第一个空间', async () => {
    const extra = await k.createSpace({ name: '数仓补笔记', type: 'custom' });
    const cat = await k.createCategory(extra.id!, 'Hive分区');
    search = new URLSearchParams({
      space: PREP_SPACE_ID,
      cat: PREP_CATEGORY_ID,
      space_id: extra.id!,
      category_id: cat.id!,
      job_card_id: JOB,
      checklist_item_id: ITEM,
    });
    renderNew();
    await waitFor(() => {
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).toBe(extra.id);
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(cat.id);
    });
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).not.toContain(JOB);
  });

  it('没有 space_id 时仍用地址栏里的 space 和 cat', async () => {
    const cats = await k.listCategories(PREP_SPACE_ID);
    const cat = cats[1]!;
    search = new URLSearchParams({ space: PREP_SPACE_ID, cat: cat.id! });
    renderNew();
    await waitFor(() => {
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).toBe(PREP_SPACE_ID);
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(cat.id);
    });
    expect(screen.queryByTestId('prep-return')).toBeNull();
  });

  it('列表上打开抽屉不带预填，仍选中地址栏里的空间和分类', async () => {
    const cats = await k.listCategories(PREP_SPACE_ID);
    const cat = cats[1]!;
    search = new URLSearchParams({ space: PREP_SPACE_ID, cat: cat.id! });
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    fireEvent.click(await screen.findByTestId('open-drawer'));
    await waitFor(() => {
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).toBe(PREP_SPACE_ID);
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(cat.id);
    });
  });

  it('离开新建页后关掉录入抽屉，列表不再被遮罩挡住', async () => {
    function Host({ showNew }: { showNew: boolean }) {
      return (
        <StrictMode>
          <KnowledgeShell>{showNew ? <KnowledgeNewPage /> : <EntryList />}</KnowledgeShell>
        </StrictMode>
      );
    }
    const view = renderWithProviders(<Host showNew />);
    expect(await screen.findByRole('dialog', { name: '录入' })).toBeTruthy();
    view.rerender(<Host showNew={false} />);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '录入' })).toBeNull());
    expect(screen.queryByTestId('dialog-overlay')).toBeNull();
  });
});
