// @vitest-environment jsdom
/** FE-3b：分类拖拽排序（AC-04-5）+ 删除空间（AC-04-4/6）+ S40 分类上限，只对 mock。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { moveId } from '@/app/knowledge/_components/SpaceActions';

const st = mockKnowledge.state;
const renderP04 = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
const names = () => screen.getAllByTestId('category-item').map((a) => a.textContent);
const drag = (from: number, to: number) => {
  const rows = screen.getAllByTestId('category-row');
  fireEvent.dragStart(rows[from]);
  fireEvent.dragOver(rows[to]);
  fireEvent.drop(rows[to]);
};

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  search = new URLSearchParams();
  push.mockReset();
});
afterEach(() => cleanup());

describe('FE-3b 分类拖拽排序', () => {
  it('moveId 把拖动项放到目标位置', () => {
    expect(moveId(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(moveId(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    const same = ['a', 'b'];
    expect(moveId(same, 'a', 'a')).toBe(same);
  });

  it('AC-04-5 拖拽调整顺序 → PUT order，刷新后顺序保持', async () => {
    const view = renderP04();
    await screen.findAllByTestId('category-item');
    const before = names();
    drag(0, 1);
    await waitFor(() => expect(names()).toEqual([before[1], before[0]]));
    const sid = st.spaces[0].id;
    const ordered = st.categories
      .filter((c) => c.space_id === sid)
      .sort((a, b) => a.sort! - b.sort!)
      .map((c) => c.name);
    expect(ordered).toEqual(['OLAP（ClickHouse）', '数据建模']);
    view.unmount();
    renderP04();
    await screen.findAllByTestId('category-item');
    expect(names()).toEqual([before[1], before[0]]);
  });

  it('AC-04-5 排序失败回滚并提示', async () => {
    server.use(
      http.put('*/api/v1/spaces/:id/categories/order', () =>
        HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 }),
      ),
    );
    renderP04();
    await screen.findAllByTestId('category-item');
    const before = names();
    drag(0, 1);
    await screen.findByRole('alert');
    expect(names()).toEqual(before);
  });
});

describe('FE-3b 删除空间', () => {
  it('AC-04-4 系统空间（读书）没有删除选项', async () => {
    const sys = {
      ...st.spaces[0],
      id: '00000000-0000-4000-8000-0000000000aa',
      name: '读书',
      type: 'reading' as const,
      role_key: null,
      is_system: true,
    };
    st.spaces.push(sys);
    search = new URLSearchParams({ space: sys.id! });
    renderP04();
    await screen.findAllByTestId('space-item');
    expect(screen.queryByTestId('delete-space')).toBeNull();
  });

  it('AC-04-6 未输入正确空间名时确认不可用；输对后删除并回传空间名', async () => {
    let body: unknown;
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'DELETE' && /\/spaces\//.test(request.url))
        body = await request.clone().json();
    });
    const sp = st.spaces.find((s) => !s.is_system && s.type !== 'reading')!;
    search = new URLSearchParams({ space: sp.id! });
    renderP04();
    fireEvent.click(await screen.findByTestId('delete-space'));
    const ok = screen.getByTestId('delete-space-confirm') as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('delete-space-name'), { target: { value: sp.name + 'x' } });
    expect(ok.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('delete-space-name'), { target: { value: sp.name } });
    expect(ok.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(ok);
    });
    await waitFor(() => expect(st.spaces.some((s) => s.id === sp.id)).toBe(false));
    expect(body).toEqual({ confirm_name: sp.name });
    expect(push).toHaveBeenCalledWith('/knowledge');
    server.events.removeAllListeners();
  });
});

const CATEGORY_LIMIT_TEXT = '每个空间最多 50 个分类，先合并或删除一些再建吧';

/** 把当前空间的分类补到 n 个（种子已有 2 个）。名字短于 20。 */
function fillCategories(n: number) {
  const sp = st.spaces[0]!;
  let i = 0;
  while (st.categories.filter((c) => c.space_id === sp.id).length < n) {
    i += 1;
    st.categories.push({
      id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`,
      space_id: sp.id,
      parent_id: null,
      name: `类${i}`,
      sort: 100 + i,
      entry_count: 0,
    });
  }
}

describe('FE-3b S40 分类上限', () => {
  it('S40 已有 50 个分类：新建分类置灰，且 data-cell=S40 红字 category.limit', async () => {
    fillCategories(50);
    renderP04();
    await waitFor(() => expect(screen.getAllByTestId('category-item')).toHaveLength(50));
    expect((screen.getByTestId('new-category') as HTMLButtonElement).disabled).toBe(true);
    const cell = document.querySelector('[data-cell="S40"]');
    expect(cell?.getAttribute('data-copy-key')).toBe('category.limit');
    expect(cell?.textContent).toBe(CATEGORY_LIMIT_TEXT);
    expect(cell?.className).toContain('text-pink-deep');
  });

  it('已有 49 个分类：新建分类可用，没有 S40', async () => {
    fillCategories(49);
    renderP04();
    await waitFor(() => expect(screen.getAllByTestId('category-item')).toHaveLength(49));
    expect((screen.getByTestId('new-category') as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector('[data-cell="S40"]')).toBeNull();
  });
});
