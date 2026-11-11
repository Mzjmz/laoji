// @vitest-environment jsdom
/** FE-3 P07 检索：AC-07-1/3/4/5、total、命中方式、分页、高亮防 XSS */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { splitMarks } from '@/lib/knowledge/highlight';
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

describe('FE-3 P07 检索', () => {
  it('AC-07-1 标题含「数据倾斜」：结果出现并高亮；显示 total 与实际模式', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: 'Hive 数据倾斜',
      content_md: '数据倾斜的成因与处理',
    });
    renderWithProviders(<SearchScreen />);
    await doSearch('数据倾斜');
    const hit = await screen.findByTestId('search-hit');
    expect(hit.textContent).toContain('Hive 数据倾斜');
    expect(hit.querySelector('mark')?.textContent).toBe('数据倾斜');
    expect(screen.getByTestId('search-summary').textContent).toBe('共 1 条 · 混合检索');
    expect(screen.getByTestId('match-type').textContent).toBe('关键词命中');
    expect(hit.textContent).toContain('数据开发');
  });

  it('命中方式 both / semantic 显示对应标签', async () => {
    server.use(
      http.post('*/api/v1/search', () =>
        HttpResponse.json({
          items: [
            { entry: { id: 'a', title: 'A', excerpt: 'x' }, match_type: 'both', highlights: [] },
            {
              entry: { id: 'b', title: 'B', excerpt: 'y' },
              match_type: 'semantic',
              highlights: [],
            },
          ],
          has_more: false,
          total: 2,
          mode_used: 'hybrid',
          degraded: false,
        }),
      ),
    );
    renderWithProviders(<SearchScreen />);
    await doSearch('q');
    await waitFor(() =>
      expect(screen.getAllByTestId('match-type').map((m) => m.textContent)).toEqual([
        '关键词 + 语义',
        '语义命中',
      ]),
    );
    expect(screen.getAllByTestId('hit-snippet').map((s) => s.textContent)).toEqual(['x', 'y']);
  });

  it('AC-07-3 无匹配：显示 S9 search.empty 和「去问 AI」', async () => {
    renderWithProviders(<SearchScreen />);
    await doSearch('完全不存在的词');
    expect(
      await screen.findByText('没找到「完全不存在的词」，试试换个说法，或者用 AI 问答'),
    ).toBeTruthy();
    expect(document.querySelector('[data-cell="S9"]')).not.toBeNull();
    expect(screen.getByTestId('ask-ai').getAttribute('href')).toBe(
      `/chat?q=${encodeURIComponent('完全不存在的词')}`,
    );
  });

  it('AC-07-4 筛选空间 A：只带 space_ids=[A]，结果只来自 A', async () => {
    const [a] = await k.listSpaces();
    const b = await k.createSpace({ name: 'B 空间', type: 'custom' });
    await k.createEntry({ space_id: b.id!, title: '星型 B 里的', content_md: '星型' });
    renderWithProviders(<SearchScreen />);
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(4));
    fireEvent.change(screen.getByTestId('search-space'), { target: { value: a!.id } });
    await doSearch('星型');
    await screen.findByTestId('search-hit');
    expect(sent.at(-1)).toMatchObject({ query: '星型', space_ids: [a!.id] });
    expect(screen.getAllByTestId('search-hit')).toHaveLength(1);
    expect(screen.getByTestId('search-hit').textContent).toContain('数据开发');
  });

  it('AC-07-5 语义不可用降级：提示 search.degraded，结果照常显示、不报错', async () => {
    server.use(
      http.post('*/api/v1/search', () =>
        HttpResponse.json({
          items: [
            { entry: { id: 'a', title: 'A', excerpt: 'x' }, match_type: 'keyword', highlights: [] },
          ],
          has_more: false,
          total: 1,
          mode_used: 'keyword',
          degraded: true,
        }),
      ),
    );
    renderWithProviders(<SearchScreen />);
    await doSearch('q');
    const d = await screen.findByTestId('search-degraded');
    expect(d.dataset.copyKey).toBe('search.degraded');
    expect(d.textContent).toBe('语义检索暂不可用，已切换为关键词检索');
    expect(screen.getByTestId('search-summary').textContent).toBe('共 1 条 · 关键词检索');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has_more 时加载更多（offset 分页）', async () => {
    const [sp] = await k.listSpaces();
    for (let i = 0; i < 24; i++)
      await k.createEntry({ space_id: sp!.id!, title: `星型 ${i}`, content_md: '星型' });
    renderWithProviders(<SearchScreen />);
    await doSearch('星型');
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(20));
    const page = document.querySelector('[data-page="P07"]');
    expect(page?.className).toContain('w-full');
    expect(page?.className ?? '').not.toMatch(/\bmax-w-/);
    expect(page?.className ?? '').not.toContain('mx-auto');
    const more = screen
      .getByTestId('search-more')
      .querySelector('[data-copy-key="common.load_more"]');
    expect(more?.textContent).toBe('加载更多');
    await act(async () => {
      fireEvent.click(screen.getByTestId('search-more'));
    });
    await waitFor(() => expect(screen.getAllByTestId('search-hit')).toHaveLength(25));
    expect(sent.at(-1)).toMatchObject({ offset: 20, limit: 20 });
    expect(screen.queryByTestId('search-more')).toBeNull();
  });

  it('高亮只认 <mark>，其余 HTML 当文本（AC-G-7）', async () => {
    expect(splitMarks('a<mark>b</mark>c')).toEqual([
      { text: 'a', mark: false },
      { text: 'b', mark: true },
      { text: 'c', mark: false },
    ]);
    server.use(
      http.post('*/api/v1/search', () =>
        HttpResponse.json({
          items: [
            {
              entry: { id: 'a', title: 'A' },
              match_type: 'keyword',
              highlights: ['<img src=x onerror=alert(1)><mark>命中</mark>'],
            },
          ],
          has_more: false,
          total: 1,
          mode_used: 'keyword',
          degraded: false,
        }),
      ),
    );
    renderWithProviders(<SearchScreen />);
    await doSearch('命中');
    const snip = await screen.findByTestId('hit-snippet');
    expect(snip.querySelector('img')).toBeNull();
    expect(snip.textContent).toBe('<img src=x onerror=alert(1)>命中');
  });
});
