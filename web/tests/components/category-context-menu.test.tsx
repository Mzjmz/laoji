// @vitest-environment jsdom
/** P04 分类栏右键菜单：右键 / Esc / 外部点击 / Shift+F10 / 长按；重命名与删除走 CategoryActions。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge, ORGANIZE_DAILY } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { CATEGORY_LONG_PRESS_MS } from '@/app/knowledge/_components/CategoryContextMenu';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const quota = (remaining: number) =>
  http.get('*/api/v1/quota', () =>
    HttpResponse.json({
      date: '2026-10-23',
      items: [
        {
          key: 'organize_daily',
          used: ORGANIZE_DAILY - remaining,
          reserved: 0,
          limit: ORGANIZE_DAILY,
          remaining,
          warn80: false,
        },
      ],
    }),
  );

const renderP04 = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

const st = mockKnowledge.state;

const clickAct = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};

beforeEach(() => {
  server.use(...knowledgeHandlers, quota(ORGANIZE_DAILY));
  mockKnowledge.reset();
  search = new URLSearchParams();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('P04 分类栏右键菜单', () => {
  it('P04 分类栏右键打开菜单，Esc 关闭', async () => {
    renderP04();
    const link = await screen.findByRole('link', { name: (text) => text.includes('数据建模') });
    fireEvent.contextMenu(link, { clientX: 12, clientY: 24 });
    const menu = screen.getByTestId('category-context-menu');
    expect(menu.className).toContain('z-20');
    expect(menu.className).not.toContain('z-30');
    expect(menu.style.left).toBe('12px');
    expect(menu.style.top).toBe('24px');
    expect(within(menu).getByRole('menuitem', { name: '重命名' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '删除' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('P04 分类栏点外部关闭右键菜单', async () => {
    renderP04();
    fireEvent.contextMenu(
      await screen.findByRole('link', { name: (text) => text.includes('数据建模') }),
    );
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('P04 分类栏方向键移动菜单项，Esc 把焦点还回分类链接', async () => {
    renderP04();
    const link = await screen.findByRole('link', { name: (text) => text.includes('数据建模') });
    link.focus();
    fireEvent.keyDown(link, { key: 'ArrowDown' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(link, { key: 'ArrowDown', altKey: true });
    const rename = screen.getByRole('menuitem', { name: '重命名' });
    expect(document.activeElement).toBe(rename);
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    const remove = screen.getByRole('menuitem', { name: '删除' });
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(document, { key: 'Home' });
    expect(document.activeElement).toBe(rename);
    fireEvent.keyDown(document, { key: 'End' });
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it('P04 分类栏 Shift+F10 打开右键菜单，单独 F10 不打开', async () => {
    renderP04();
    const link = await screen.findByRole('link', { name: (text) => text.includes('OLAP') });
    fireEvent.keyDown(link, { key: 'F10' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '重命名' })).toBeTruthy();
  });

  it('P04 分类栏长按打开菜单，短按和鼠标长按不打开', async () => {
    renderP04();
    const link = await screen.findByRole('link', { name: (text) => text.includes('OLAP') });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.touchStart(link);
    fireEvent.touchEnd(link);
    await act(async () => {
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS);
    });
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.pointerDown(link, { pointerType: 'mouse', clientX: 4, clientY: 8, button: 0 });
    await act(async () => {
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS);
    });
    fireEvent.pointerUp(link);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.touchStart(link);
    await act(async () => {
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS);
    });
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('P04 分类栏右键重命名走原来的重命名', async () => {
    renderP04();
    fireEvent.contextMenu(
      await screen.findByRole('link', { name: (text) => text.includes('OLAP') }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.change(screen.getByTestId('rename-category-name'), { target: { value: '任务调度' } });
    await clickAct('rename-category-submit');
    await waitFor(() => expect(st.categories.map((c) => c.name)).toContain('任务调度'));
  });

  it('AC-04-2 右键删除有条目的分类：弹窗显示 entry_count，必须选移到其他分类或一起删除', async () => {
    renderP04();
    fireEvent.contextMenu(
      await screen.findByRole('link', { name: (text) => text.includes('数据建模') }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }));
    expect(screen.getByRole('dialog').textContent).toContain('确定删除分类「数据建模」？');
    await act(async () => {
      fireEvent.click(screen.getByTestId('delete-category-ask'));
    });
    const dlg = await screen.findByRole('dialog');
    expect(dlg.querySelector('[data-cell="S6"]')).toBeTruthy();
    expect(within(dlg).getByTestId('delete-category-count').textContent).toBe(
      '分类下有 1 条，请选择处理方式',
    );
    expect(within(dlg).getByText('移到其他分类')).toBeTruthy();
    expect(within(dlg).getByText('一起删除（1 条条目会被删除）')).toBeTruthy();
    expect((within(dlg).getByTestId('delete-category-confirm') as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(within(dlg).getByTestId('mode-move'));
    await act(async () => {
      fireEvent.click(within(dlg).getByTestId('delete-category-confirm'));
    });
    await waitFor(() => expect(st.categories.map((c) => c.name)).toEqual(['OLAP（ClickHouse）']));
  });

  it('F03 读书空间的分类右键同样可以重命名和删除', async () => {
    const created = mockKnowledge.provisionRoles([
      { key: 'data_dev', name: '数据开发岗', categories: ['建模'] },
    ]);
    const reading = created.find((s) => s.type === 'reading');
    await k.createCategory(reading!.id!, '书摘');
    search = new URLSearchParams({ space: reading!.id! });
    renderP04();
    fireEvent.contextMenu(
      await screen.findByRole('link', { name: (text) => text.includes('书摘') }),
    );
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: '重命名' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '删除' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '重命名' }));
    expect(screen.getByTestId('rename-category-name')).toBeTruthy();
  });
});
