// @vitest-environment jsdom
/** Q13-06 P07：有结果时摘要带 q 与「问老己」，分数两位小数；跳转与 S9「去问 AI」相同。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { mockChat } from '@/mocks/fe-b-chat';
import * as k from '@/lib/knowledge/api';
import { askAiHref } from '@/app/knowledge/search/_components/SearchSummary';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

beforeEach(() => {
  nav.pathname = '/knowledge/search';
  nav.reset();
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => {
  cleanup();
});

const doSearch = async (q: string) => {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value: q } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('search-submit'));
  });
};

describe('Q13-06 P07 结果摘要', () => {
  it('AC-07-3 有结果：摘要原样显示 q，命中条数仍在，「问老己」与去问 AI 同一预填地址', async () => {
    const q = '倾斜?a=1&b=2';
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: q, content_md: '正文' });
    renderWithProviders(<SearchScreen />);
    await doSearch(`  ${q}  `);
    expect(await screen.findByTestId('search-hit')).toBeTruthy();
    expect(screen.getByTestId('search-summary').textContent).toBe('共 1 条 · 混合检索');
    expect(screen.getByTestId('search-result-summary').getAttribute('data-hit-count')).toBe('1');
    const ask = screen.getByTestId('ask-laoji');
    expect(ask.getAttribute('data-q')).toBe(q);
    expect(ask.textContent).toBe(`问老己「${q}」`);
    expect(ask.getAttribute('href')).toBe(askAiHref(q));
    expect(screen.getByTestId('hit-score').textContent).toBe('1.00');
    expect(screen.getByTestId('match-type').textContent).toBe('关键词命中');
  });

  it('AC-07-3 点击问老己与去问 AI 相同：只预填对话输入框，不自动发送', async () => {
    const q = '倾斜?a=1&b=2';
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: q, content_md: '正文' });
    renderWithProviders(<SearchScreen />);
    await doSearch(q);
    const ask = await screen.findByTestId('ask-laoji');
    const href = ask.getAttribute('href') ?? '';
    expect(href).toBe(askAiHref(q));
    ask.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(ask);
    cleanup();
    nav.pathname = '/chat';
    nav.reset(href.slice(href.indexOf('?') + 1));
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    expect(await screen.findByText('想聊点什么？')).toBeTruthy();
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).value).toBe(q);
    expect(mockChat.state.convs).toHaveLength(0);
    expect(mockChat.state.messages).toHaveLength(0);
  });

  it('AC-07-3 无匹配仍显示 S9 search.empty 和「去问 AI」，不出现问老己', async () => {
    const q = '完全不存在的词';
    renderWithProviders(<SearchScreen />);
    await doSearch(q);
    expect(await screen.findByText('没找到「完全不存在的词」，试试换个说法，或者用 AI 问答')).toBeTruthy();
    expect(document.querySelector('[data-cell="S9"]')).not.toBeNull();
    expect(screen.getByTestId('ask-ai').getAttribute('href')).toBe(askAiHref(q));
    expect(screen.getByRole('link', { name: '去问 AI' }).getAttribute('href')).toBe(askAiHref(q));
    expect(screen.queryByTestId('ask-laoji')).toBeNull();
    expect(screen.queryByTestId('hit-score')).toBeNull();
  });

  it('AC-07-1 P07 每条结果显示命中方式，分数保留两位小数，摘要条数用 total', async () => {
    server.use(
      http.post('*/api/v1/search', () =>
        HttpResponse.json({
          items: [
            { entry: { id: 'a', title: 'A', excerpt: 'x' }, match_type: 'both', score: 0.956 },
            { entry: { id: 'b', title: 'B', excerpt: 'y' }, match_type: 'semantic', score: 0.8 },
            { entry: { id: 'c', title: 'C', excerpt: 'z' }, match_type: 'keyword', score: 0 },
            { entry: { id: 'd', title: 'D', excerpt: 'w' }, match_type: 'keyword', score: 1 },
          ],
          has_more: false,
          total: 9,
          mode_used: 'hybrid',
          degraded: false,
        }),
      ),
    );
    renderWithProviders(<SearchScreen />);
    await doSearch('分数样本');
    await waitFor(() => expect(screen.getAllByTestId('hit-score')).toHaveLength(4));
    expect(screen.getAllByTestId('hit-score').map((el) => el.textContent)).toEqual([
      '0.96',
      '0.80',
      '0.00',
      '1.00',
    ]);
    expect(screen.getAllByTestId('match-type').map((el) => el.textContent)).toEqual([
      '关键词 + 语义',
      '语义命中',
      '关键词命中',
      '关键词命中',
    ]);
    expect(screen.getByTestId('search-summary').textContent).toBe('共 9 条 · 混合检索');
    expect(screen.getByTestId('search-result-summary').getAttribute('data-hit-count')).toBe('9');
    expect(screen.getByTestId('ask-laoji').getAttribute('data-q')).toBe('分数样本');
    expect(screen.getByTestId('ask-laoji').textContent).toBe('问老己「分数样本」');
  });
});
