// @vitest-environment jsdom
/** P07 左栏：难度与排序（F07，AC-07-4 结果只来自所选条件）。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { DIFFICULTY_LABEL } from '@/lib/knowledge/labels';
import {
  INITIAL_SEARCH_FILTERS,
  mergeSearchFilters,
} from '@/app/knowledge/search/_components/SearchFilters';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/search',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

let sent: Record<string, unknown>[] = [];
beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  sent = [];
  server.events.on('request:start', async ({ request }) => {
    if (request.url.endsWith('/search')) sent.push(await request.clone().json());
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

const doSearch = async (q: string) => {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value: q } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('search-submit'));
  });
};

const stamp = (id: string | undefined, updated_at: string) => {
  const row = mockKnowledge.state.entries.find((e) => e.id === id);
  if (row) row.updated_at = updated_at;
};

describe('P07 难度与排序', () => {
  it('F07 AC-07-4 默认相关度：请求体 sort=relevance，any 不带 difficulty', async () => {
    expect(mergeSearchFilters({ query: 'q', mode: 'hybrid' }, INITIAL_SEARCH_FILTERS)).toEqual({
      query: 'q',
      mode: 'hybrid',
      space_ids: undefined,
      sort: 'relevance',
    });
    expect(
      mergeSearchFilters({ query: 'q', mode: 'hybrid' }, INITIAL_SEARCH_FILTERS),
    ).not.toHaveProperty('difficulty');
    renderWithProviders(<SearchScreen />);
    expect(screen.getByTestId('search-filters').dataset.difficulty).toBe('any');
    expect(screen.getByTestId('search-filters').dataset.sort).toBe('relevance');
    expect(screen.getByRole('button', { name: '相关度' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: DIFFICULTY_LABEL.junior }).textContent).toBe('初级');
    expect(screen.getByRole('button', { name: DIFFICULTY_LABEL.mid }).textContent).toBe('中级');
    expect(screen.getByRole('button', { name: DIFFICULTY_LABEL.senior }).textContent).toBe('高级');
    await doSearch('筛词');
    await waitFor(() => expect(sent.at(-1)?.sort).toBe('relevance'));
    expect(sent.at(-1)).not.toHaveProperty('difficulty');
  });

  it('F07 AC-07-4 难度初级：只带 difficulty=junior，结果只来自初级', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: '初级筛词',
      content_md: '筛词',
      difficulty: 'junior',
    });
    await k.createEntry({
      space_id: sp!.id!,
      title: '高级筛词',
      content_md: '筛词',
      difficulty: 'senior',
    });
    renderWithProviders(<SearchScreen />);
    fireEvent.click(screen.getByRole('button', { name: '初级' }));
    await doSearch('筛词');
    await screen.findByTestId('search-hit');
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ query: '筛词', difficulty: 'junior', sort: 'relevance' }),
    );
    expect(screen.getAllByTestId('search-hit')).toHaveLength(1);
    expect(screen.getByTestId('search-hit').textContent).toContain('初级筛词');
    expect(screen.queryByText('高级筛词')).toBeNull();
  });

  it('F07 AC-07-4 难度中级与高级：结果只来自所选难度', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: '中级筛词',
      content_md: '筛词',
      difficulty: 'mid',
    });
    await k.createEntry({
      space_id: sp!.id!,
      title: '高级筛词乙',
      content_md: '筛词',
      difficulty: 'senior',
    });
    renderWithProviders(<SearchScreen />);
    await doSearch('筛词');
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: '中级' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ difficulty: 'mid' }));
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(1));
    expect(screen.getByTestId('search-hit').textContent).toContain('中级筛词');
    fireEvent.click(screen.getByRole('button', { name: '高级' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ difficulty: 'senior' }));
    await waitFor(() =>
      expect(screen.getByTestId('search-hit').textContent).toContain('高级筛词乙'),
    );
    expect(screen.queryByText('中级筛词')).toBeNull();
  });

  it('F07 AC-07-4 再点已选难度回到 any：difficulty 省略，结果不再被难度收窄', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: '初级筛词丙',
      content_md: '筛词',
      difficulty: 'junior',
    });
    await k.createEntry({
      space_id: sp!.id!,
      title: '中级筛词丙',
      content_md: '筛词',
      difficulty: 'mid',
    });
    renderWithProviders(<SearchScreen />);
    fireEvent.click(screen.getByRole('button', { name: '初级' }));
    await doSearch('筛词');
    await screen.findByTestId('search-hit');
    fireEvent.click(screen.getByRole('button', { name: '初级' }));
    await waitFor(() =>
      expect(screen.getByTestId('search-filters').dataset.difficulty).toBe('any'),
    );
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(2));
    expect(sent.at(-1)).not.toHaveProperty('difficulty');
    expect(sent.at(-1)).toMatchObject({ sort: 'relevance', query: '筛词' });
  });

  it('F07 AC-07-4 改排序为最近更新：不点搜索也重跑，sort=updated，结果按更新时间', async () => {
    const [sp] = await k.listSpaces();
    const older = await k.createEntry({
      space_id: sp!.id!,
      title: '旧笔记筛词',
      content_md: '筛词',
      difficulty: 'junior',
    });
    const newer = await k.createEntry({
      space_id: sp!.id!,
      title: '新笔记筛词',
      content_md: '筛词',
      difficulty: 'junior',
    });
    stamp(older.id, '2020-01-01T00:00:00.000Z');
    stamp(newer.id, '2024-06-01T00:00:00.000Z');
    renderWithProviders(<SearchScreen />);
    await doSearch('筛词');
    await waitFor(() =>
      expect(screen.getAllByTestId('search-hit')[0]?.textContent).toContain('旧笔记筛词'),
    );
    const before = sent.length;
    fireEvent.click(screen.getByRole('button', { name: '最近更新' }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(before));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ sort: 'updated', query: '筛词' }));
    expect(sent.at(-1)).not.toHaveProperty('difficulty');
    await waitFor(() => {
      const hits = screen.getAllByTestId('search-hit').map((el) => el.textContent ?? '');
      expect(hits[0]).toContain('新笔记筛词');
      expect(hits[1]).toContain('旧笔记筛词');
    });
  });

  it('F07 AC-07-4 未搜索时改筛选不发请求', async () => {
    renderWithProviders(<SearchScreen />);
    fireEvent.click(screen.getByRole('button', { name: '高级' }));
    fireEvent.click(screen.getByRole('button', { name: '最近更新' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toEqual([]);
    expect(screen.getByTestId('search-filters').dataset.difficulty).toBe('senior');
    expect(screen.getByTestId('search-filters').dataset.sort).toBe('updated');
  });
});
