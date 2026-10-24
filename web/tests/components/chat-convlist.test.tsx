// @vitest-environment jsdom
/**
 * ConvList：北京时间跨 0 点的今天 / 昨天 / 更早，重命名 0、空白、50 与 51 码点，
 * 删除当前会话的去向，搜索无结果文案。
 * PRD P12 只分组「今天」「更早」：昨天和更早都进「更早」，不单列「昨天」。
 * 已有断言不在这里重复：首句标题与置顶、标题失败截 30 字、搜索命中、
 * 无匹配短句在整页上出现一次、重命名成功后改列表、窄屏折叠。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createConversation, RENAME_TITLE_MAX, updateConversation } from '@/lib/chat/api';
import { resolveError } from '@/lib/errors';
import { mockChat } from '@/mocks/fe-b-chat';
import { server } from '@/mocks/node';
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

import { ConvList } from '@/app/chat/_components/ConvList';
import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

/** 北京时间 2026-10-24 00:00 = 2026-10-23T16:00:00.000Z。前后各 1 分钟。 */
const BEFORE_MIDNIGHT = '2026-10-23T15:59:00.000Z';
const AFTER_MIDNIGHT = '2026-10-23T16:01:00.000Z';
const TWO_DAYS_BEFORE = '2026-10-22T04:00:00.000Z';
const JUST_AFTER = '刚过零点';
const JUST_BEFORE = '零点之前';
const EARLIER = '两天前的会话';

function setUpdatedAt(id: string, iso: string) {
  const row = mockChat.state.convs.find((c) => c.id === id);
  if (!row) throw new Error(`missing conv ${id}`);
  row.updated_at = iso;
}

function titleOf(id: string) {
  return mockChat.state.convs.find((c) => c.id === id)?.title ?? null;
}

function renderList() {
  return renderWithProviders(
    <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />,
  );
}

function sectionText(heading: string) {
  const h = screen.getByRole('heading', { name: heading });
  const section = h.closest('section');
  expect(section).toBeTruthy();
  return section?.textContent ?? '';
}

function renderChat() {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  nav.pathname = '/chat';
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function seedUserMessage(conversationId: string, content: string) {
  mockChat.state.messages.push({
    id: `20000000-0000-4000-8000-${conversationId.slice(-12)}`,
    conversation_id: conversationId,
    role: 'user',
    content,
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    status: 'ok',
    created_at: BEFORE_MIDNIGHT,
  });
}

async function openMenu(title: string, action: '重命名' | '删除') {
  const row = (await screen.findByRole('button', { name: title })).closest('li') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: '会话菜单' }));
  fireEvent.click(within(row).getByRole('button', { name: action }));
}

/** 点保存后等到 PATCH 结束。客户端若直接拒绝，则不会发 PATCH。 */
async function saveRename(next: string) {
  const gate = { started: false, done: false };
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET')
    ).toUpperCase();
    const patch = method === 'PATCH' && url.includes('/conversations/');
    if (patch) gate.started = true;
    try {
      return await prev(input, init);
    } finally {
      if (patch) gate.done = true;
    }
  }) as typeof fetch;
  try {
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
    });
    if (!gate.started) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    if (gate.started) {
      await waitFor(() => expect(gate.done).toBe(true));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  } finally {
    globalThis.fetch = prev;
  }
  return gate.started;
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ConvList 分组、重命名、删除、搜索', () => {
  it('AC-10-1 北京时间 0 点前后 1 分钟分到不同组；昨天和更早都在「更早」', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BEFORE_MIDNIGHT));
    const after = await createConversation({ type: 'chat', use_kb: false });
    const before = await createConversation({ type: 'chat', use_kb: false });
    const older = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(after.id!, { title: JUST_AFTER });
    await updateConversation(before.id!, { title: JUST_BEFORE });
    await updateConversation(older.id!, { title: EARLIER });
    setUpdatedAt(after.id!, AFTER_MIDNIGHT);
    setUpdatedAt(before.id!, BEFORE_MIDNIGHT);
    setUpdatedAt(older.id!, TWO_DAYS_BEFORE);

    renderList();
    expect(await screen.findByRole('button', { name: JUST_BEFORE })).toBeTruthy();
    expect(sectionText('今天')).toContain(JUST_BEFORE);
    expect(sectionText('今天')).not.toContain(JUST_AFTER);
    expect(sectionText('更早')).toContain(JUST_AFTER);
    expect(sectionText('更早')).toContain(EARLIER);
    expect(screen.queryByRole('heading', { name: '昨天' })).toBeNull();
    cleanup();

    vi.setSystemTime(new Date(AFTER_MIDNIGHT));
    renderList();
    expect(await screen.findByRole('button', { name: JUST_AFTER })).toBeTruthy();
    expect(sectionText('今天')).toContain(JUST_AFTER);
    expect(sectionText('今天')).not.toContain(JUST_BEFORE);
    expect(sectionText('更早')).toContain(JUST_BEFORE);
    expect(sectionText('更早')).toContain(EARLIER);
    expect(sectionText('今天')).not.toBe(sectionText('更早'));
  });

  it('AC-10-1 重命名恰好 30 字可以保存', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '待改标题' });
    renderList();
    await openMenu('待改标题', '重命名');
    const next = '题'.repeat(30);
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
    expect(titleOf(c.id!)).toBe(next);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('AC-10-1 重命名为 0 字不写回，原标题还在', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '不能改空' });
    renderList();
    await openMenu('不能改空', '重命名');
    const submitted = await saveRename('');
    expect(submitted).toBe(false);
    expect(titleOf(c.id!)).toBe('不能改空');
    expect(screen.getByRole('button', { name: '不能改空' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '未命名' })).toBeNull();
  });

  it('AC-10-1 重命名为空白不提交，原标题还在', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '不能改空白' });
    renderList();
    await openMenu('不能改空白', '重命名');
    const submitted = await saveRename('   ');
    expect(submitted).toBe(false);
    expect(titleOf(c.id!)).toBe('不能改空白');
    expect(screen.getByRole('button', { name: '不能改空白' })).toBeTruthy();
  });

  it('AC-10-1 重命名恰好 50 个码点可以保存', async () => {
    expect(RENAME_TITLE_MAX).toBe(50);
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '待改长标题' });
    renderList();
    await openMenu('待改长标题', '重命名');
    const next = '题'.repeat(50);
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
    expect(titleOf(c.id!)).toBe(next);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('AC-10-1 重命名为 51 个码点不写回，原标题还在', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '不能超长' });
    renderList();
    await openMenu('不能超长', '重命名');
    const tooLong = '题'.repeat(51);
    const submitted = await saveRename(tooLong);
    expect(submitted).toBe(false);
    expect(Array.from(tooLong).length).toBe(51);
    expect(titleOf(c.id!)).toBe('不能超长');
    expect(screen.getByRole('button', { name: '不能超长' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: tooLong })).toBeNull();
  });

  it('AC-10-1 重命名按码点计数，49 个汉字加一个 emoji 共 50 码点可以保存', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '码点标题' });
    renderList();
    await openMenu('码点标题', '重命名');
    const next = `${'题'.repeat(49)}👍`;
    expect(Array.from(next).length).toBe(50);
    expect(next.length).toBe(51);
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: next },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
    expect(titleOf(c.id!)).toBe(next);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('服务端 400 VALIDATION_ERROR 时保留原标题，并用对照表文案提示', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '服务端原标题' });
    const rejected = {
      code: 'VALIDATION_ERROR' as const,
      message: 'VALIDATION_ERROR',
      details: { field: 'title' },
    };
    const mapped = resolveError(rejected);
    server.use(
      http.patch('*/api/v1/conversations/:conversationId', () =>
        HttpResponse.json(rejected, { status: 400 }),
      ),
    );
    renderList();
    await openMenu('服务端原标题', '重命名');
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: '服务端不收' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe(mapped.key);
    expect(alert.textContent).toBe(mapped.text);
    expect(titleOf(c.id!)).toBe('服务端原标题');
    expect(screen.getByRole('button', { name: '服务端原标题' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '服务端不收' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('删除唯一的当前会话后进入空态，标题和正文都不留', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '只剩这一条' });
    seedUserMessage(c.id!, '这句话删掉后不该还在');
    nav.reset(`c=${c.id}`);
    renderChat();
    expect(await screen.findByRole('heading', { level: 1, name: '只剩这一条' })).toBeTruthy();
    expect(await screen.findByText('这句话删掉后不该还在')).toBeTruthy();
    await openMenu('只剩这一条', '删除');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }));
    expect(await screen.findByText('想聊点什么？')).toBeTruthy();
    expect(document.querySelector('[data-cell="S20"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '只剩这一条' })).toBeNull();
    expect(screen.queryByText('这句话删掉后不该还在')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: '只剩这一条' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(nav.push).toHaveBeenCalledWith('/chat');
  });

  it('删除当前会话后进入空态或下一条，被删的标题和正文不留', async () => {
    const current = await createConversation({ type: 'chat', use_kb: false });
    const next = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(current.id!, { title: '当前这条' });
    await updateConversation(next.id!, { title: '下一条会话' });
    seedUserMessage(current.id!, '当前正文不该留下');
    nav.reset(`c=${current.id}`);
    renderChat();
    expect(await screen.findByText('当前正文不该留下')).toBeTruthy();
    await openMenu('当前这条', '删除');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '当前这条' })).toBeNull());
    expect(screen.queryByText('当前正文不该留下')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: '当前这条' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    const openedNext =
      screen.getByRole('button', { name: '下一条会话' }).getAttribute('aria-current') === 'true';
    const empty = screen.queryByText('想聊点什么？') !== null;
    expect(empty || openedNext).toBe(true);
  });

  it('删除列表最后一项时打开上一条', async () => {
    const newer = await createConversation({ type: 'chat', use_kb: false });
    const middle = await createConversation({ type: 'chat', use_kb: false });
    const last = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(newer.id!, { title: '较新的会话' });
    await updateConversation(middle.id!, { title: '中间的会话' });
    await updateConversation(last.id!, { title: '最后一条' });
    const now = Date.now();
    setUpdatedAt(newer.id!, new Date(now).toISOString());
    setUpdatedAt(middle.id!, new Date(now - 60_000).toISOString());
    setUpdatedAt(last.id!, new Date(now - 120_000).toISOString());
    seedUserMessage(last.id!, '最后一条的正文');
    nav.reset(`c=${last.id}`);
    renderChat();
    expect(await screen.findByRole('button', { name: '最后一条' })).toBeTruthy();
    await openMenu('最后一条', '删除');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '最后一条' })).toBeNull());
    expect(screen.getByRole('button', { name: '中间的会话' }).getAttribute('aria-current')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: '较新的会话' }).getAttribute('aria-current'),
    ).toBeNull();
    expect(screen.queryByText('想聊点什么？')).toBeNull();
    expect(screen.queryByText('最后一条的正文')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: '最后一条' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(nav.push).toHaveBeenCalledWith(`/chat?c=${middle.id}`);
  });

  it('AC-10-3 搜索无结果只显示「没有匹配的会话」，分组标题不留', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '边界会话' });
    renderList();
    expect(await screen.findByRole('heading', { name: '今天' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), {
      target: { value: '没有这个词' },
    });
    const list = screen.getByTestId('conv-list');
    expect(await within(list).findByText('没有匹配的会话')).toBeTruthy();
    expect(within(list).queryByRole('heading', { name: '今天' })).toBeNull();
    expect(within(list).queryByRole('heading', { name: '更早' })).toBeNull();
    expect(within(list).queryByRole('button', { name: '边界会话' })).toBeNull();
    expect(list.textContent).not.toContain('没找到');
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), { target: { value: '' } });
    expect(await screen.findByRole('button', { name: '边界会话' })).toBeTruthy();
    expect(screen.queryByText('没有匹配的会话')).toBeNull();
    expect(screen.getByRole('heading', { name: '今天' })).toBeTruthy();
  });
});
