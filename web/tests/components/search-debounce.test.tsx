// @vitest-environment jsdom
/** Q18-02 P07：输入停顿 300ms 后检索（F07）。回车和搜索按钮立即提交并取消等待。Cmd-K / Ctrl-K 不在本文件（曾声明不实现）；C7d/Q3-03 残留见 search-shortcut.test.tsx。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/search',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

const PAUSE_MS = 300;

let sent: Record<string, unknown>[] = [];
let paths: string[] = [];

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  sent = [];
  paths = [];
  server.events.on('request:start', async ({ request }) => {
    const url = new URL(request.url);
    paths.push(url.pathname);
    if (url.pathname.endsWith('/search')) sent.push(await request.clone().json());
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  server.events.removeAllListeners();
});

const input = () => screen.getByTestId('search-input') as HTMLInputElement;

const type = (value: string) => {
  fireEvent.change(input(), { target: { value } });
};

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** 检索发出后，mock 响应写在下一轮计时上。这一步不再 setParams。 */
const settle = async () => {
  if (screen.queryByTestId('search-skeleton')) await advance(1);
};

const searchPaths = () => paths.filter((p) => p.endsWith('/search'));

describe('P07 输入停顿 300ms 后检索', () => {
  it('AC-07-1 停顿 300ms 后检索「数据倾斜」：结果出现并高亮，每页 20，连续输入 299ms 内不请求', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: 'Hive 数据倾斜',
      content_md: '数据倾斜的成因与处理',
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderWithProviders(<SearchScreen />);
    type('数');
    await advance(200);
    type('数据倾');
    await advance(200);
    type('数据倾斜');
    await advance(PAUSE_MS - 1);
    expect(searchPaths()).toEqual([]);
    expect(sent).toEqual([]);
    expect(screen.queryByTestId('search-hit')).toBeNull();
    await advance(1);
    expect(searchPaths()).toEqual(['/api/v1/search']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      query: '数据倾斜',
      mode: 'hybrid',
      sort: 'relevance',
      offset: 0,
      limit: 20,
    });
    expect(paths.some((p) => p.includes('quota'))).toBe(false);
    await settle();
    expect(sent).toHaveLength(1);
    const hit = screen.getByTestId('search-hit');
    expect(hit.textContent).toContain('Hive 数据倾斜');
    expect(hit.querySelector('mark')?.textContent).toBe('数据倾斜');
  });

  it('AC-07-3 停顿 300ms 后无匹配：显示 S9 和「去问 AI」', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderWithProviders(<SearchScreen />);
    type('完全不存在的词');
    await advance(PAUSE_MS - 1);
    expect(searchPaths()).toEqual([]);
    expect(document.querySelector('[data-cell="S9"]')).toBeNull();
    await advance(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ query: '完全不存在的词', limit: 20 });
    await settle();
    expect(sent).toHaveLength(1);
    expect(screen.getByText('没找到「完全不存在的词」，试试换个说法，或者用 AI 问答')).toBeTruthy();
    expect(document.querySelector('[data-cell="S9"]')).not.toBeNull();
    expect(screen.getByTestId('ask-ai').getAttribute('href')).toBe(
      `/chat?q=${encodeURIComponent('完全不存在的词')}`,
    );
  });

  it('搜索按钮立即检索并取消等待，不重复请求', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderWithProviders(<SearchScreen />);
    type('数据倾斜');
    await advance(100);
    expect(searchPaths()).toEqual([]);
    await act(async () => {
      fireEvent.click(screen.getByTestId('search-submit'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ query: '数据倾斜', limit: 20 });
    await advance(PAUSE_MS);
    expect(sent).toHaveLength(1);
    expect(searchPaths()).toEqual(['/api/v1/search']);
  });

  it('回车立即检索并取消等待，不重复请求', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderWithProviders(<SearchScreen />);
    type('星型');
    await advance(100);
    expect(searchPaths()).toEqual([]);
    await act(async () => {
      fireEvent.submit(screen.getByRole('search'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ query: '星型', limit: 20 });
    await advance(PAUSE_MS);
    expect(sent).toHaveLength(1);
  });

  it('清空输入不发检索', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderWithProviders(<SearchScreen />);
    type('数据倾斜');
    await advance(100);
    fireEvent.click(screen.getByTestId('search-clear'));
    expect(input().value).toBe('');
    await advance(PAUSE_MS);
    expect(searchPaths()).toEqual([]);

    type('数据倾斜');
    await advance(100);
    type('');
    await advance(PAUSE_MS);
    expect(searchPaths()).toEqual([]);

    type('   ');
    await advance(PAUSE_MS);
    fireEvent.submit(screen.getByRole('search'));
    await advance(PAUSE_MS);
    expect(sent).toEqual([]);
    expect(searchPaths()).toEqual([]);
  });
});
