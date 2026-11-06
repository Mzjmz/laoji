// @vitest-environment jsdom
/** P04 条目列表筛选：难度与排序（GET /entries difficulty、sort=updated_desc|created_desc|title_asc）。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { t } from '@/lib/i18n';
import { DIFFICULTY_LABEL } from '@/lib/knowledge/labels';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';

const SORTS = ['updated_desc', 'created_desc', 'title_asc'] as const;

let urls: string[] = [];
beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  search = new URLSearchParams();
  urls = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/entries')) {
      urls.push(request.url);
    }
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

const renderList = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

const filters = () => screen.getByTestId('entry-filters');

const press = (name: string) => fireEvent.click(within(filters()).getByRole('button', { name }));

const queries = () => urls.map((url) => new URL(url).searchParams);

const lastQuery = () => queries().at(-1);

const stamp = (id: string | undefined, field: 'created_at' | 'updated_at', value: string) => {
  const row = mockKnowledge.state.entries.find((e) => e.id === id);
  if (row) row[field] = value;
};

describe('P04 条目列表筛选', () => {
  it('P04 筛选 默认 updated_desc：GET /entries 带 sort=updated_desc，不带 difficulty 与 cursor', async () => {
    renderList();
    expect((await screen.findByTestId('entry-filters')).dataset.sort).toBe('updated_desc');
    expect(filters().dataset.difficulty).toBe('any');
    expect(
      within(filters()).getByRole('button', { name: '更新时间' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(filters()).getByRole('button', { name: DIFFICULTY_LABEL.junior }).textContent,
    ).toBe('初级');
    expect(within(filters()).getByRole('button', { name: DIFFICULTY_LABEL.mid }).textContent).toBe(
      '中级',
    );
    expect(
      within(filters()).getByRole('button', { name: DIFFICULTY_LABEL.senior }).textContent,
    ).toBe('高级');
    await screen.findByTestId('entry-card');
    await waitFor(() => expect(lastQuery()?.get('sort')).toBe('updated_desc'));
    const q = lastQuery()!;
    expect(SORTS).toContain(q.get('sort'));
    expect(q.get('difficulty')).toBeNull();
    expect(q.get('cursor')).toBeNull();
    expect(q.get('limit')).toBe('20');
    expect(q.get('space_id')).toBeTruthy();
  });

  it('P04 筛选 难度初级：difficulty=junior，结果只来自初级', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: '初级筛选条', difficulty: 'junior' });
    await k.createEntry({ space_id: sp!.id!, title: '高级筛选条', difficulty: 'senior' });
    renderList();
    await screen.findByText('高级筛选条');
    press('初级');
    await waitFor(() => expect(lastQuery()?.get('difficulty')).toBe('junior'));
    expect(lastQuery()?.get('sort')).toBe('updated_desc');
    expect(lastQuery()?.get('cursor')).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(1));
    expect(screen.getByTestId('entry-card').textContent).toContain('初级筛选条');
    expect(screen.queryByText('高级筛选条')).toBeNull();
    expect(screen.queryByText('星型模型和雪花模型的区别')).toBeNull();
  });

  it('P04 筛选 难度中级与高级：difficulty 为 mid 或 senior，结果只来自所选难度', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: '中级筛选条', difficulty: 'mid' });
    await k.createEntry({ space_id: sp!.id!, title: '高级筛选乙', difficulty: 'senior' });
    renderList();
    await screen.findByText('高级筛选乙');
    press('中级');
    await waitFor(() => expect(lastQuery()?.get('difficulty')).toBe('mid'));
    await waitFor(() => {
      const cards = screen.getAllByTestId('entry-card');
      expect(cards).toHaveLength(2);
      expect(cards.some((card) => card.textContent?.includes('中级筛选条'))).toBe(true);
    });
    expect(screen.queryByText('高级筛选乙')).toBeNull();
    press('高级');
    await waitFor(() => expect(lastQuery()?.get('difficulty')).toBe('senior'));
    expect(lastQuery()?.get('cursor')).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(1));
    expect(screen.getByTestId('entry-card').textContent).toContain('高级筛选乙');
    expect(screen.queryByText('中级筛选条')).toBeNull();
  });

  it('P04 筛选 再点已选难度：difficulty 省略，结果不再按难度收窄', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: '初级筛选丙', difficulty: 'junior' });
    await k.createEntry({ space_id: sp!.id!, title: '中级筛选丙', difficulty: 'mid' });
    renderList();
    await screen.findByText('初级筛选丙');
    press('初级');
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(1));
    press('初级');
    await waitFor(() => expect(filters().dataset.difficulty).toBe('any'));
    await waitFor(() =>
      expect(screen.getAllByTestId('entry-card').length).toBeGreaterThanOrEqual(3),
    );
    await waitFor(() => expect(lastQuery()?.has('difficulty')).toBe(false));
    expect(lastQuery()?.get('sort')).toBe('updated_desc');
    expect(lastQuery()?.get('cursor')).toBeNull();
    expect(screen.getByText('初级筛选丙')).toBeTruthy();
    expect(screen.getByText('中级筛选丙')).toBeTruthy();
  });

  it('P04 筛选 改排序 created_desc 与 title_asc：从第 1 页重取且不带 cursor', async () => {
    const [sp] = await k.listSpaces();
    const older = await k.createEntry({
      space_id: sp!.id!,
      title: '0-first 筛选',
      difficulty: 'junior',
    });
    const newer = await k.createEntry({
      space_id: sp!.id!,
      title: '1-second 筛选',
      difficulty: 'junior',
    });
    stamp(older.id, 'created_at', '2020-01-01T00:00:00.000Z');
    stamp(newer.id, 'created_at', '2024-06-01T00:00:00.000Z');
    for (let i = 0; i < 20; i++) {
      const pad = await k.createEntry({
        space_id: sp!.id!,
        title: `9-pad ${String(i).padStart(2, '0')}`,
      });
      stamp(pad.id, 'created_at', '2019-01-01T00:00:00.000Z');
    }
    renderList();
    await waitFor(() => expect(screen.getAllByTestId('entry-card')).toHaveLength(20));
    fireEvent.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(queries().some((q) => q.get('cursor') != null)).toBe(true));
    press('创建时间');
    await waitFor(() => expect(lastQuery()?.get('sort')).toBe('created_desc'));
    expect(lastQuery()?.get('cursor')).toBeNull();
    expect(lastQuery()?.has('difficulty')).toBe(false);
    await waitFor(() => {
      const titles = screen.getAllByTestId('entry-card').map((el) => el.textContent ?? '');
      const iNew = titles.findIndex((t) => t.includes('1-second 筛选'));
      const iOld = titles.findIndex((t) => t.includes('0-first 筛选'));
      expect(iNew).toBeGreaterThanOrEqual(0);
      expect(iNew).toBeLessThan(iOld);
    });
    fireEvent.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(lastQuery()?.get('cursor')).toBeTruthy());
    press('标题');
    await waitFor(() => expect(lastQuery()?.get('sort')).toBe('title_asc'));
    expect(lastQuery()?.get('cursor')).toBeNull();
    expect(SORTS).toContain(lastQuery()?.get('sort'));
    await waitFor(() => {
      const titles = screen.getAllByTestId('entry-card').map((el) => el.textContent ?? '');
      const iA = titles.findIndex((t) => t.includes('0-first 筛选'));
      const iZ = titles.findIndex((t) => t.includes('1-second 筛选'));
      expect(iA).toBeGreaterThanOrEqual(0);
      expect(iA).toBeLessThan(iZ);
    });
  });

  it('P04 筛选 S5 分类无条目：空态文案与「录入第一条」不变', async () => {
    const [sp] = await k.listSpaces();
    const cats = await k.listCategories(sp!.id!);
    search = new URLSearchParams({ space: sp!.id!, cat: cats[1]!.id! });
    renderList();
    const empty = await screen.findByText(t('category.empty', { 分类名: 'OLAP（ClickHouse）' }));
    expect(empty.getAttribute('data-copy-key')).toBe('category.empty');
    expect(empty.closest('[data-cell="S5"]')).toBeTruthy();
    expect(screen.getByTestId('first-entry').textContent).toBe('录入第一条');
    expect(filters().dataset.sort).toBe('updated_desc');
    press('高级');
    await waitFor(() => expect(lastQuery()?.get('difficulty')).toBe('senior'));
    expect(lastQuery()?.get('sort')).toBe('updated_desc');
    expect(lastQuery()?.get('cursor')).toBeNull();
    expect(lastQuery()?.get('category_id')).toBe(cats[1]!.id);
    expect(
      (await screen.findByText(t('category.empty', { 分类名: 'OLAP（ClickHouse）' }))).getAttribute(
        'data-copy-key',
      ),
    ).toBe('category.empty');
    expect(screen.getByTestId('first-entry').textContent).toBe('录入第一条');
    expect(screen.queryByText('没有符合筛选的条目')).toBeNull();
  });
});
