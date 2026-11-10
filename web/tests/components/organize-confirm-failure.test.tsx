// @vitest-environment jsdom
/** FX90-01：确认入库失败留在对比页。勾选和标题还在，能看见原因，可以再点一次。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { ApiError } from '@/lib/errors';
import { COPY } from '@/lib/generated/error-map';
import * as k from '@/lib/knowledge/api';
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
const rejections: unknown[] = [];
const onRejection = (reason: unknown) => {
  rejections.push(reason);
};

beforeEach(() => {
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
  search = new URLSearchParams();
  mockKnowledge.reset();
  server.use(...knowledgeHandlers);
});
afterEach(() => {
  process.off('unhandledRejection', onRejection);
  cleanup();
});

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

const comparePage = () => document.querySelector('[data-page="P06-compare"]') as HTMLElement;

/** 改标题、取消第二条勾选，失败后这些都还在。 */
async function editThenFail() {
  const before = alive().length;
  const items = screen.getAllByTestId('organize-item');
  fireEvent.change(within(items[0]!).getByRole('textbox'), { target: { value: '改过的甲' } });
  fireEvent.click(within(items[1]!).getByRole('checkbox'));
  expect(screen.getByTestId('picked').textContent).toBe('已选 1/2');
  await clickAct('confirm-organize');
  const page = comparePage();
  const alert = await within(page).findByRole('alert');
  expect(alert.getAttribute('data-copy-key')).toBe('common.error');
  expect(alert.textContent).toBe(COPY['common.error']);
  expect(screen.getByTestId('original').textContent).toContain('甲');
  const kept = screen.getAllByTestId('organize-item');
  expect(kept).toHaveLength(2);
  expect((within(kept[0]!).getByRole('textbox') as HTMLInputElement).value).toBe('改过的甲');
  expect((within(kept[1]!).getByRole('textbox') as HTMLInputElement).value).toBe('乙');
  expect((within(kept[0]!).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  expect((within(kept[1]!).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(kept[0]!.querySelector('p')?.textContent).toBe('甲\n说明');
  expect(screen.getByTestId('picked').textContent).toBe('已选 1/2');
  const confirm = screen.getByTestId('confirm-organize') as HTMLButtonElement;
  expect(confirm.disabled).toBe(false);
  expect(confirm.textContent).toBe('确认入库 1 条');
  expect(screen.queryByText(/已入库/)).toBeNull();
  expect(alive()).toHaveLength(before);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(rejections).toEqual([]);
}

describe('确认入库失败留在对比页', () => {
  it('confirmOrganize 拒绝 500 ApiError：对比页还在，条目和勾选还在，看见原因', async () => {
    const categoryId = st.categories[0]!.id!;
    search = new URLSearchParams({ cat: categoryId });
    server.use(http.post('*/api/v1/organize/:taskId/confirm', () => err(500, 'INTERNAL_ERROR')));
    const rejected = await k
      .confirmOrganize('00000000-0000-4000-8000-000000000001', {
        items: [{ title: 'probe', content_md: 'probe', category_id: categoryId }],
      })
      .then(
        () => {
          throw new Error('confirmOrganize should reject');
        },
        (reason: unknown) => reason,
      );
    expect(rejected).toBeInstanceOf(ApiError);
    expect(rejected).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    await organizeToCompare('甲\n说明\n\n乙\n说明');
    await editThenFail();
  });

  it('confirmOrganize 拒绝 TypeError：同样留在对比页，再点一次可以入库', async () => {
    const categoryId = st.categories[0]!.id!;
    search = new URLSearchParams({ cat: categoryId });
    const before = alive().length;
    server.use(http.post('*/api/v1/organize/:taskId/confirm', () => HttpResponse.error()));
    await expect(
      k.confirmOrganize('00000000-0000-4000-8000-000000000001', {
        items: [{ title: 'probe', content_md: 'probe', category_id: categoryId }],
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await organizeToCompare('甲\n说明\n\n乙\n说明');
    await editThenFail();
    server.use(...knowledgeHandlers);
    await clickAct('confirm-organize');
    await waitFor(() => expect(document.querySelector('[data-page="P06-compare"]')).toBeNull());
    expect(await screen.findByText('已入库 1 条')).toBeTruthy();
    expect(alive()).toHaveLength(before + 1);
    expect(alive().some((row) => row.title === '改过的甲')).toBe(true);
    expect(alive().some((row) => row.title === '乙')).toBe(false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(rejections).toEqual([]);
  });
});
