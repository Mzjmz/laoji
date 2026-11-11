// @vitest-environment jsdom
/** FE-4 P13 对话部分。PPT 四步面板不在这里。 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createConversation, sendStream } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { confirmOrganize } from '@/lib/knowledge/api';
import { runOrganize } from '@/lib/knowledge/organize';
import { mockChat } from '@/mocks/fe-b-chat';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { nav } from '../chat-nav';
import { setViewport } from '../narrow';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';
import { POSE_ASSET } from '@/components/ui/Xiaoji';

const READING_EMPTY = '还没有读书会话，新建一个开始读书吧';

const readingEntries = () =>
  mockKnowledge.state.entries.filter((e) => e.source_type === 'reading' && !e.deleted);

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});
const DEFAULT_WIDTH = window.innerWidth;
afterEach(() => {
  cleanup();
  setViewport(DEFAULT_WIDTH);
});

const MAIN_EMPTY = '[data-cell="S32"] [data-copy-key="reading.empty"]';

async function openNew() {
  renderWithProviders(<ReadingScreen />);
  const s32 = (
    await screen.findByText(READING_EMPTY, {
      selector: MAIN_EMPTY,
    })
  ).closest('[data-cell="S32"]') as HTMLElement;
  fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
  return screen.findByRole('dialog');
}

describe('FE-4 P13 读书会话', () => {
  it('AC-11-3 没有读书会话时显示 S32', async () => {
    renderWithProviders(<ReadingScreen />);
    const copy = await screen.findByText(READING_EMPTY, { selector: MAIN_EMPTY });
    const s32 = copy.closest('[data-cell="S32"]') as HTMLElement;
    expect(document.querySelector('[data-page="P13"]')).toBeTruthy();
    expect(copy.getAttribute('data-copy-key')).toBe('reading.empty');
    expect(copy.textContent).toBe(READING_EMPTY);
    expect(copy.textContent).toBe(t('reading.empty'));
    const pose = s32.querySelector('[data-pose="empty"]');
    expect(pose?.getAttribute('src')).toBe(POSE_ASSET.empty);
  });

  it('AC-11-3 宽屏空态按钮仍是新建读书会话', async () => {
    setViewport(1280);
    renderWithProviders(<ReadingScreen />);
    const s32 = (await screen.findByText(READING_EMPTY, { selector: MAIN_EMPTY })).closest(
      '[data-cell="S32"]',
    ) as HTMLElement;
    const create = within(s32).getByRole('button', { name: '新建读书会话' });
    expect(create.textContent).toBe('新建读书会话');
    expect(within(s32).queryByRole('button', { name: '+ 新建读书会话' })).toBeNull();
    const list = screen.getByTestId('conv-list');
    expect(list.closest('section')?.getAttribute('style')).toContain('--shell-chat-list');
    expect(document.querySelector('aside.w-80')).toBeNull();
  });

  it('AC-11-1 书名为空不能创建；书名或作者超过 50 字时提示', async () => {
    const dlg = await openNew();
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(document.querySelector('[data-field="book_title"]')?.textContent).toBe('书名不能为空');
    fireEvent.change(screen.getByRole('textbox', { name: '书名' }), {
      target: { value: '书'.repeat(51) },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(document.querySelector('[data-field="book_title"]')?.textContent).toBe(
      '书名最多 50 个字',
    );
    fireEvent.change(screen.getByRole('textbox', { name: '书名' }), { target: { value: '好书' } });
    fireEvent.change(screen.getByRole('textbox', { name: '作者' }), {
      target: { value: '人'.repeat(51) },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const authorAlert = document.querySelector('[data-field="book_author"]');
    expect(authorAlert?.textContent).toBe(t('conversation.book_author_too_long'));
    expect(authorAlert?.getAttribute('data-copy-key')).toBe('conversation.book_author_too_long');
    expect(mockChat.state.convs).toHaveLength(0);
  });

  it('AC-11-2 发送笔记后返回观点、金句、章节、感悟，并计 1 次 qa', async () => {
    const dlg = await openNew();
    expect(within(dlg).getByTestId('char-count').textContent).toBe('0/20000');
    fireEvent.change(screen.getByRole('textbox', { name: '书名' }), {
      target: { value: '深度工作' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '作者' }), {
      target: { value: '纽波特' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '笔记' }), {
      target: { value: '今天读到把复杂度关在边界里' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: '《深度工作》' })).toBeTruthy();
    const bubble = await screen.findByText(/观点：/);
    expect(bubble.textContent).toContain('金句');
    expect(bubble.textContent).toContain('章节');
    expect(bubble.textContent).toContain('感悟');
    expect(mockChat.state.qaUsed).toBe(1);
    expect(screen.getByRole('textbox', { name: '说说你的想法…' })).toBeTruthy();
    expect(screen.getByTestId('char-count').textContent).toBe('0/20000');
  });

  it('笔记文件作为第一句附件发送', async () => {
    // jsdom 的 FormData 与 undici fetch 不兼容，mock 里解析 multipart 会失败；这里只验证前端把 file_id 带进第一句
    server.use(
      http.post('*/api/v1/files', () => {
        const id = '00000000-0000-4000-8000-00000000f001';
        mockChat.putFile(id, { parse_status: 'done' });
        return HttpResponse.json({ id, status: 'ready' }, { status: 201 });
      }),
    );
    const dlg = await openNew();
    fireEvent.change(screen.getByRole('textbox', { name: '书名' }), {
      target: { value: '附件书' },
    });
    const file = new File(['# 摘录'], 'note.md', { type: 'text/markdown' });
    fireEvent.change(screen.getByLabelText('笔记文件'), { target: { files: [file] } });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    await screen.findByText(/（附件）note.md/);
    expect(mockChat.state.lastSend?.file_ids?.length).toBe(1);
    expect(mockChat.state.qaUsed).toBe(1);
  });

  it('制作 PPT 只出现范围确认卡片，不发起问答，也不渲染四步面板', async () => {
    const c = await createConversation({ type: 'reading', book_title: '深度工作' });
    nav.reset(`c=${c.id}`);
    renderWithProviders(<ReadingScreen />);
    fireEvent.click(await screen.findByRole('button', { name: '制作 PPT' }));
    expect(screen.getByTestId('scope-card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByText('可以改章节、用途和页数。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认范围' }));
    expect(screen.getByText('已确认')).toBeTruthy();
    expect(mockChat.state.qaUsed).toBe(0);
    expect(mockChat.state.messages.every((m) => !m.card_type)).toBe(true);
    expect(screen.queryByText('大纲')).toBeNull();
    expect(screen.queryByText('选择模板')).toBeNull();
  });

  it('读书消息里写「制作 PPT」时，流式事件带 scope_confirm', async () => {
    const c = await createConversation({ type: 'reading', book_title: '卡片书' });
    let card = '';
    await sendStream(
      c.id!,
      { content: '帮我制作 PPT' },
      {
        onCard: (x) => {
          card = x.card_type;
        },
      },
    ).done;
    expect(card).toBe('scope_confirm');
    expect(mockChat.state.qaUsed).toBe(1);
  });

  it('AC-13-1 确认前不建读书分类；确认后新增以书名命名的分类，source=reading', async () => {
    const c = await createConversation({ type: 'reading', book_title: '深度工作' });
    expect(mockKnowledge.state.spaces.some((s) => s.type === 'reading')).toBe(false);
    const org = await runOrganize({ source: { conversation_id: c.id! } });
    expect(mockKnowledge.state.spaces.some((s) => s.type === 'reading')).toBe(false);
    expect(org.hint).toBeUndefined();
    const saved = await confirmOrganize(org.task_id!, {
      items: (org.items ?? []).map((it) => ({ ...it, source_type: 'manual' as const })),
    });
    expect(saved.every((e) => e.source_type === 'reading')).toBe(true);
    const space = mockKnowledge.state.spaces.find((s) => s.type === 'reading');
    expect(
      mockKnowledge.state.categories.some((x) => x.space_id === space?.id && x.name === '深度工作'),
    ).toBe(true);
    expect(readingEntries()).toHaveLength(saved.length);
  });

  it('AC-13-2 同一本书再存时提示已有条数，只新增不覆盖', async () => {
    const c = await createConversation({ type: 'reading', book_title: '深度工作' });
    const first = await runOrganize({ source: { conversation_id: c.id! } });
    const saved = await confirmOrganize(first.task_id!, { items: first.items ?? [] });
    const ids = saved.map((e) => e.id);
    const again = await runOrganize({ source: { conversation_id: c.id! } });
    expect(again.hint).toContain('3');
    const more = await confirmOrganize(again.task_id!, { items: again.items ?? [] });
    expect(more).toHaveLength(3);
    const all = readingEntries();
    expect(all).toHaveLength(6);
    expect(ids.every((id) => all.some((e) => e.id === id))).toBe(true);
    expect(mockKnowledge.state.categories.filter((x) => x.name === '深度工作')).toHaveLength(1);
  });

  it('AC-13-1 AC-13-2 页面确认入库后提示已有笔记，旧条目还在', async () => {
    const dlg = await openNew();
    fireEvent.change(screen.getByRole('textbox', { name: '书名' }), {
      target: { value: '深度工作' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { level: 1, name: '《深度工作》' });
    fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
    const deposit = await screen.findByRole('dialog');
    expect(mockKnowledge.state.spaces.some((s) => s.type === 'reading')).toBe(false);
    fireEvent.click(within(deposit).getByRole('button', { name: '确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const ids = readingEntries().map((e) => e.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(mockKnowledge.state.categories.some((x) => x.name === '深度工作')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
    expect(await screen.findByText('这本书已经有 3 条笔记')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认' }));
    await waitFor(() => expect(readingEntries()).toHaveLength(ids.length * 2));
    expect(ids.every((id) => readingEntries().some((e) => e.id === id))).toBe(true);
  });

  it('AC-13-1 确认后使 spaces 与 categories 查询失效', async () => {
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    try {
      const dlg = await openNew();
      fireEvent.change(screen.getByRole('textbox', { name: '书名' }), {
        target: { value: '深度工作' },
      });
      fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
      await screen.findByRole('heading', { level: 1, name: '《深度工作》' });
      spy.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
      const deposit = await screen.findByRole('dialog');
      fireEvent.click(within(deposit).getByRole('button', { name: '确认' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const filters = spy.mock.calls.map(
        (call) =>
          call[0] as
            | {
                queryKey?: readonly unknown[];
                predicate?: (q: { queryKey: readonly unknown[] }) => boolean;
              }
            | undefined,
      );
      expect(filters.some((f) => f?.queryKey?.length === 1 && f.queryKey[0] === 'spaces')).toBe(
        true,
      );
      expect(filters.some((f) => f?.queryKey?.length === 1 && f.queryKey[0] === 'entries')).toBe(
        true,
      );
      const categories = { queryKey: ['spaces', 'space-1', 'categories'] as const };
      const spacesOnly = { queryKey: ['spaces'] as const };
      expect(
        filters.some(
          (f) => f?.predicate?.(categories) === true && f.predicate(spacesOnly) === false,
        ),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
