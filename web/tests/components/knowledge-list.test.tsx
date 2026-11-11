// @vitest-environment jsdom
/** FE-3 P04 列表：空间 / 分类 / 条目（excerpt、cursor 分页）、S4 / S5 / S29 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { t } from '@/lib/i18n';
import { setViewport } from '../narrow';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { KB_ASIDE_MIN, KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const renderP04 = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  search = new URLSearchParams();
});
afterEach(() => cleanup());

describe('FE-3 P04 知识库列表', () => {
  it('S29 加载中：空间、条目显示骨架屏', async () => {
    server.use(
      http.get('*/api/v1/spaces', async () => {
        await delay('infinite');
        return HttpResponse.json([]);
      }),
    );
    renderP04();
    expect(screen.getByTestId('spaces-skeleton')).toBeTruthy();
    expect(screen.getByTestId('entries-skeleton')).toBeTruthy();
  });

  it('S29 加载失败 → 重试后出列表', async () => {
    let n = 0;
    server.use(
      http.get('*/api/v1/spaces', () => {
        n += 1;
        return n === 1
          ? HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 })
          : undefined;
      }),
    );
    renderP04();
    fireEvent.click(within(await screen.findByTestId('spaces-failed')).getByText('重试'));
    expect((await screen.findAllByTestId('space-item'))[0]!.textContent).toContain('数据开发');
  });

  it('S4 无空间：提示先建一个', async () => {
    server.use(http.get('*/api/v1/spaces', () => HttpResponse.json([])));
    renderP04();
    const title = await screen.findByText(t('space.empty'));
    expect(title.getAttribute('data-copy-key')).toBe('space.empty');
    expect(title.textContent).toBe('还没有空间，先建一个吧');
    expect(screen.getByTestId('shell-title').textContent).toBe('知识库');
  });

  it('空间带条目数，分类按 sort 排列（AC-04-5 排序保存后刷新顺序保持）', async () => {
    const [sp] = await k.listSpaces();
    const cats = await k.listCategories(sp!.id!);
    await k.reorderCategories(sp!.id!, [cats[1]!.id!, cats[0]!.id!]);
    renderP04();
    const items = await screen.findAllByTestId('category-item');
    expect(items.map((i) => i.textContent)).toEqual(['OLAP（ClickHouse）0', '数据建模1']);
    expect(screen.getByTestId('space-item').textContent).toContain('1');
  });

  it('条目卡片用 excerpt 显示摘要，带难度、标签、来源', async () => {
    renderP04();
    const crumb = await screen.findByTestId('kb-crumb');
    expect(crumb.className).toContain('text-xs');
    expect(crumb.className).toContain('text-fg-3');
    expect(crumb.textContent).toBe('数据开发');
    expect(document.querySelector('[data-page="P04"] h1')).toBeNull();
    const card = await screen.findByTestId('entry-card');
    expect(within(card).getByTestId('entry-excerpt').textContent).toMatch(/^星型模型/);
    expect(card.textContent).toContain('中级');
    expect(card.textContent).toContain('#建模');
    expect(card.textContent).toContain('手写');
  });

  it('cursor 分页：20 条一页，加载更多后取完即隐藏', async () => {
    const [sp] = await k.listSpaces();
    for (let i = 0; i < 24; i++) await k.createEntry({ space_id: sp!.id!, title: `e${i}` });
    renderP04();
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(20));
    const more = screen
      .getByTestId('load-more')
      .querySelector('[data-copy-key="common.load_more"]');
    expect(more?.textContent).toBe(t('common.load_more'));
    fireEvent.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(25));
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('S5 分类无条目：显示「<分类> 还是空的」', async () => {
    const [sp] = await k.listSpaces();
    const cats = await k.listCategories(sp!.id!);
    search = new URLSearchParams({ space: sp!.id!, cat: cats[1]!.id! });
    renderP04();
    const title = await screen.findByText(t('category.empty', { 分类名: 'OLAP（ClickHouse）' }));
    expect(title.getAttribute('data-copy-key')).toBe('category.empty');
    expect(title.textContent).toBe('OLAP（ClickHouse） 还是空的');
    expect(screen.getByTestId('kb-crumb').textContent).toBe('数据开发 / OLAP（ClickHouse）');
  });

  it('未选分类且没有条目：空态走 category.empty_all', async () => {
    server.use(
      http.get('*/api/v1/entries', () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    renderP04();
    const title = await screen.findByText(t('category.empty_all'));
    expect(title.getAttribute('data-copy-key')).toBe('category.empty_all');
    expect(title.textContent).toBe('当前分类还没有条目');
  });

  it('UX90-05 配额只在顶栏，搜索与录入同为按钮', async () => {
    setViewport(1280);
    renderP04();
    const crumb = await screen.findByTestId('kb-crumb');
    const list = crumb.closest('[data-page="P04"]');
    expect(list).toBeTruthy();
    expect(list!.querySelector('[data-quota="organize_daily"]')).toBeNull();
    expect(list!.querySelector('[data-quota="qa_daily"]')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('shell-title').textContent).toBe('数据开发'));
    const slot = screen.getByTestId('shell-quota');
    await waitFor(() => expect(slot.querySelector('[data-quota="organize_daily"]')).toBeTruthy());
    expect(slot.querySelector('[data-quota="qa_daily"]')).toBeNull();

    const search = screen.getByTestId('to-search');
    const entry = screen.getByTestId('open-drawer');
    expect(search.tagName).toBe('A');
    expect(search.getAttribute('href')).toBe('/knowledge/search');
    expect(entry.tagName).toBe('BUTTON');
    for (const token of [
      'inline-flex',
      'rounded-pill',
      'h-8',
      'px-4',
      'text-xs',
      'min-h-11',
      'bg-primary',
    ]) {
      expect(search.className).toContain(token);
      expect(entry.className).toContain(token);
    }

    fireEvent.click(entry);
    const drawer = await screen.findByRole('dialog', { name: '录入' });
    expect(drawer.querySelector('[data-quota]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '问老己' }));
    const panel = document.querySelector('[data-page="P08"]');
    expect(panel).toBeTruthy();
    expect(panel!.querySelector('[data-quota]')).toBeNull();
    await waitFor(() => expect(slot.querySelector('[data-quota="qa_daily"]')).toBeTruthy());
    expect(slot.querySelector('[data-quota="organize_daily"]')).toBeTruthy();
  });

  it('UX90-05 宽屏问老己在右栏时顶栏并排整理和问答', async () => {
    setViewport(KB_ASIDE_MIN);
    renderP04();
    await waitFor(() => expect(screen.getByTestId('shell-title').textContent).toBe('数据开发'));
    expect(screen.queryByTestId('narrow-ask')).toBeNull();
    const slot = screen.getByTestId('shell-quota');
    await waitFor(() => expect(slot.querySelector('[data-quota="qa_daily"]')).toBeTruthy());
    expect(slot.querySelector('[data-quota="organize_daily"]')).toBeTruthy();
    const panel = document.querySelector('[data-page="P08"]');
    expect(panel).toBeTruthy();
    expect(panel!.querySelector('[data-quota]')).toBeNull();
    const list = screen.getByTestId('kb-crumb').closest('[data-page="P04"]');
    expect(list!.querySelector('[data-quota]')).toBeNull();
    setViewport(1024);
  });
});
