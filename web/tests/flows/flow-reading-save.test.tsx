// @vitest-environment jsdom
/**
 * Q18-11：P13 空态 → 建书名 → 发笔记 → 确认存入知识库 → 读书空间出现书名分类。
 * 再存一次出现 reading.kb_dup，只追加条目。RTL + MSW，不走 Playwright，不调真实模型。
 * 书名和笔记都是虚构的。页面切换走外壳导航，和产品里从读书进知识库同一条链接。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { mockChat } from '@/mocks/fe-b-chat';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { nav } from '../chat-nav';
import { setViewport } from '../narrow';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        rest.onClick?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        nav.pathname = href.split('?')[0] || '/';
        nav.push(href);
      }}
    >
      {children}
    </a>
  ),
}));

import { usePathname, useSearchParams } from 'next/navigation';
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';

const BOOK = '虚构书甲';
const NOTE = '把虚构例子写进笔记里';
const PARTS = ['观点', '金句', '感悟'] as const;

function readingEntries() {
  return mockKnowledge.state.entries.filter((e) => e.source_type === 'reading' && !e.deleted);
}

/** 订阅地址栏，点主导航时在读书页和知识库之间换页。 */
function ReadingSaveFlow() {
  useSearchParams();
  const path = usePathname() ?? '';
  if (path.startsWith('/knowledge')) {
    return (
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>
    );
  }
  return <ReadingScreen />;
}

function renderFlow() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retry: false, staleTime: 0 },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReadingSaveFlow />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function clickHref(href: string) {
  const link = screen.getAllByRole('link').find((el) => el.getAttribute('href') === href);
  if (!link) throw new Error(`missing link ${href}`);
  fireEvent.click(link);
}

const MAIN_EMPTY = '[data-cell="S32"] [data-copy-key="reading.empty"]';

async function openCreate() {
  const copy = await screen.findByText(t('reading.empty'), { selector: MAIN_EMPTY });
  const s32 = copy.closest('[data-cell="S32"]') as HTMLElement;
  fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
  return screen.findByRole('dialog', { name: '新建读书会话' });
}

async function createBook() {
  const dlg = await openCreate();
  fireEvent.change(within(dlg).getByRole('textbox', { name: '书名' }), {
    target: { value: BOOK },
  });
  fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
  expect(await screen.findByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeTruthy();
}

async function sendNote() {
  fireEvent.change(screen.getByRole('textbox', { name: '说说你的想法…' }), {
    target: { value: NOTE },
  });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(await screen.findByText(NOTE)).toBeTruthy();
  const bubble = await screen.findByText(/观点：/);
  expect(bubble.textContent).toContain('金句');
  expect(bubble.textContent).toContain('章节');
  expect(bubble.textContent).toContain('感悟');
}

async function confirmDeposit(dup: number | null) {
  fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
  const dlg = await screen.findByRole('dialog', { name: '存入知识库' });
  for (const part of PARTS) expect(within(dlg).getByText(`${BOOK}·${part}`)).toBeTruthy();
  const banner = dlg.querySelector('[data-copy-key="reading.kb_dup"]');
  if (dup == null) {
    expect(banner).toBeNull();
  } else {
    expect(banner?.textContent).toBe(t('reading.kb_dup', { n: dup }));
  }
  expect(mockKnowledge.state.categories.some((c) => c.name === BOOK)).toBe(dup != null);
  fireEvent.click(within(dlg).getByRole('button', { name: '确认' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

async function showBookCategory(count: number) {
  clickHref('/knowledge');
  const spaces = await screen.findAllByTestId('space-item');
  const reading = spaces.find((el) => el.textContent?.includes('读书 · 系统空间'));
  expect(reading).toBeTruthy();
  fireEvent.click(reading!);
  await waitFor(() => {
    const cats = screen.getAllByTestId('category-item');
    expect(cats).toHaveLength(1);
    expect(cats[0]?.textContent).toContain(BOOK);
    expect(cats[0]?.textContent).toContain(String(count));
  });
  fireEvent.click(screen.getByTestId('category-item'));
  await waitFor(() => {
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('读书');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(BOOK);
  });
  const cards = await screen.findAllByTestId('entry-card');
  expect(cards).toHaveLength(count);
  for (const card of cards) expect(card.textContent).toContain('读书');
  for (const part of PARTS) {
    expect(screen.getAllByText(`${BOOK}·${part}`)).toHaveLength(count / PARTS.length);
  }
}

async function backToBook() {
  clickHref('/reading');
  fireEvent.click(await screen.findByRole('button', { name: BOOK }));
  expect(await screen.findByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeTruthy();
}

const DEFAULT_WIDTH = window.innerWidth;

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  setViewport(1280);
});

afterEach(() => {
  cleanup();
  setViewport(DEFAULT_WIDTH);
});

describe('读书存入知识库主流程', () => {
  it('AC-11-3 没有读书会话时显示 reading.empty', async () => {
    renderFlow();
    const copy = await screen.findByText(t('reading.empty'), { selector: MAIN_EMPTY });
    const s32 = copy.closest('[data-cell="S32"]') as HTMLElement;
    expect(document.querySelector('[data-page="P13"]')).toBeTruthy();
    expect(s32).toBeTruthy();
    expect(copy.getAttribute('data-copy-key')).toBe('reading.empty');
    expect(copy.textContent).toBe(t('reading.empty'));
    expect(s32.querySelector('[data-pose="empty"]')).toBeTruthy();
    expect(within(s32).getByRole('button', { name: '新建读书会话' })).toBeTruthy();
    expect(mockChat.state.convs).toHaveLength(0);
    expect(mockKnowledge.state.spaces.some((s) => s.type === 'reading')).toBe(false);
  });

  it('AC-11-1 书名为空不能创建，超过 50 字提示 conversation.book_title_too_long', async () => {
    renderFlow();
    const dlg = await openCreate();
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const emptyAlert = document.querySelector('[data-field="book_title"]');
    expect(emptyAlert?.textContent).toBe('书名不能为空');
    expect(emptyAlert?.getAttribute('data-copy-key')).toBeNull();
    fireEvent.change(within(dlg).getByRole('textbox', { name: '书名' }), {
      target: { value: '书'.repeat(51) },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const longAlert = document.querySelector('[data-field="book_title"]');
    expect(longAlert?.textContent).toBe(t('conversation.book_title_too_long'));
    expect(longAlert?.getAttribute('data-copy-key')).toBe('conversation.book_title_too_long');
    expect(mockChat.state.convs).toHaveLength(0);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByText(t('reading.empty'), { selector: MAIN_EMPTY })).toBeTruthy();
  });

  it('AC-13-1 确认前没有该书分类，确认后读书空间显示书名分类且条目 source=reading', async () => {
    renderFlow();
    await createBook();
    await sendNote();
    expect(mockKnowledge.state.spaces.some((s) => s.type === 'reading')).toBe(false);
    expect(readingEntries()).toHaveLength(0);
    await confirmDeposit(null);
    const saved = readingEntries();
    expect(saved.length).toBe(PARTS.length);
    expect(saved.every((e) => e.source_type === 'reading')).toBe(true);
    expect(mockKnowledge.state.categories.filter((c) => c.name === BOOK)).toHaveLength(1);
    await showBookCategory(saved.length);
  });

  it('AC-13-2 再存显示 reading.kb_dup，只新增不覆盖', async () => {
    renderFlow();
    await createBook();
    await sendNote();
    await confirmDeposit(null);
    const before = readingEntries().map((e) => ({
      id: e.id,
      title: e.title,
      content_md: e.content_md,
    }));
    await backToBook();
    await confirmDeposit(before.length);
    const after = readingEntries();
    expect(after).toHaveLength(before.length * 2);
    for (const old of before) {
      const row = after.find((e) => e.id === old.id);
      expect(row?.title).toBe(old.title);
      expect(row?.content_md).toBe(old.content_md);
      expect(row?.source_type).toBe('reading');
    }
    const added = after.filter((e) => !before.some((old) => old.id === e.id));
    expect(added).toHaveLength(before.length);
    expect(added.every((e) => e.source_type === 'reading')).toBe(true);
    expect(mockKnowledge.state.categories.filter((c) => c.name === BOOK)).toHaveLength(1);
    await showBookCategory(after.length);
  });
});
