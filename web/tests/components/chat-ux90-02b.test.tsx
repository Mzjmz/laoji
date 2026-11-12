// @vitest-environment jsdom
/**
 * UX90-02b：气泡宽度、生成中计时、输入框内停止、发送旁无配额、会话列表加载播报。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse, delay } from 'msw';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Bubbles } from '@/app/chat/_components/turn';
import { ConvList } from '@/app/chat/_components/ConvList';
import { COPY } from '@/lib/generated/error-map';
import { clearHiddenMemory, type Message } from '@/lib/chat/api';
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

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

const HIDDEN = 'fx-chat-hidden-conv';
const MSG = '*/api/v1/conversations/:conversationId/messages';
const LIST = '*/api/v1/conversations';
const LONG = `https://example.com/${'a'.repeat(180)}`;

function message(role: 'user' | 'assistant', content: string): Message {
  return {
    id:
      role === 'user'
        ? '30000000-0000-4000-8000-000000000011'
        : '30000000-0000-4000-8000-000000000012',
    role,
    content,
    status: 'ok',
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback: null,
    created_at: '2026-10-24T00:00:00.000Z',
  };
}

function renderChat() {
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

function holdNextPost() {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let armed = false;
  server.use(
    http.post(MSG, async () => {
      if (!armed) return undefined;
      await gate;
      return undefined;
    }),
  );
  return {
    arm() {
      armed = true;
    },
    release,
  };
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(HIDDEN);
  clearHiddenMemory();
  nav.reset();
});

describe('UX90-02b 气泡、计时、停止与加载播报', () => {
  it('用户气泡随内容且最多 72%（窄屏 85%），助手最多 80%，长链接整段还在', () => {
    render(
      <Bubbles
        messages={[message('user', LONG), message('assistant', '回答里也有 ' + LONG)]}
        live=""
        busy={false}
        onRetry={() => undefined}
        onFeedback={() => undefined}
      />,
    );
    const user = document.querySelector('article[data-role="user"] > div');
    const assistant = document.querySelector('article[data-role="assistant"] > div');
    expect(user?.textContent).toContain(LONG);
    expect(assistant?.textContent).toContain(LONG);
    for (const box of [user, assistant]) {
      expect(box?.className).toContain('min-w-0');
      expect(box?.className).toContain('[overflow-wrap:anywhere]');
      expect(box?.className ?? '').not.toContain('overflow-hidden');
    }
    expect(user?.className).toContain('w-fit');
    expect(user?.className).toContain('max-w-[85%]');
    expect(user?.className).toContain('xl:max-w-[72%]');
    expect(assistant?.className).toContain('max-w-[80%]');
  });

  it('消息列与输入列共用 --chat-col，busy 时框内是停止并显示已进行', async () => {
    const hold = holdNextPost();
    renderChat();
    await screen.findByText('想聊点什么？');
    const column = screen.getByTestId('chat-column');
    expect(column.className).toContain('mx-auto');
    expect(column.className).toContain('[width:var(--chat-col)]');
    expect(column.className).toContain('max-w-full');
    expect(column.getAttribute('style') ?? '').not.toContain('max-width');
    expect(column.style.maxWidth).toBe('');
    const row = screen.getByTestId('p12-input-row');
    expect(column.contains(row)).toBe(true);
    expect(row.className).toContain('sticky');
    expect(row.className).toContain('bottom-0');
    expect(row.querySelector('[data-quota="qa_daily"]')).toBeNull();
    const idle = screen.getByTestId('composer').closest('[data-testid="composer-frame"]');
    expect(idle).toBeTruthy();
    expect(within(idle as HTMLElement).getByRole('button', { name: '发送' })).toBeTruthy();

    hold.arm();
    fireEvent.change(screen.getByTestId('composer'), { target: { value: LONG } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const pending = await waitFor(() => {
      const node = document.querySelector('[data-role="user"][data-status="pending"]');
      expect(node?.textContent).toContain(LONG);
      return node as HTMLElement;
    });
    expect(pending.className).toContain('w-fit');
    expect(pending.className).toContain('min-w-0');
    expect(pending.className).toContain('max-w-[85%]');
    expect(pending.className).toContain('xl:max-w-[72%]');
    expect(pending.className).toContain('[overflow-wrap:anywhere]');
    const live = await screen.findByTestId('organizing');
    expect(live.textContent ?? '').not.toContain('组织语言');
    expect(live.querySelector('[data-copy-key="common.elapsed"]')?.textContent).toMatch(
      /已进行 \d+ 分 \d+ 秒/,
    );
    const frame = screen.getByTestId('composer').closest('[data-testid="composer-frame"]');
    const stop = within(frame as HTMLElement).getByRole('button', { name: COPY['common.stop'] });
    expect(stop.getAttribute('data-copy-key')).toBe('common.stop');
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull();
    expect(row.querySelector('[data-quota="qa_daily"]')).toBeNull();
    hold.release();
  });

  it('短对话列宽由 width 取 --chat-col，max-w-full 只在父级更窄时截断', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    const column = screen.getByTestId('chat-column');
    const parent = column.parentElement as HTMLElement;
    parent.style.width = '1280px';
    parent.style.setProperty('--chat-col', '720px');

    const parentStyle = getComputedStyle(parent);
    expect(parentStyle.width).toBe('1280px');
    expect(parentStyle.getPropertyValue('--chat-col').trim()).toBe('720px');
    expect(Number.parseInt(parentStyle.width, 10)).toBeGreaterThan(
      Number.parseInt(parentStyle.getPropertyValue('--chat-col'), 10),
    );

    // jsdom 不编译 Tailwind，也不做布局，所以读不到使用像素，var() 也不会被替换。
    // 这里只挂上这两条 class 在 Tailwind 里的指定值，getComputedStyle 才能看见宽度规则：
    // width 是 var(--chat-col)（父上已设 720px，小于父宽 1280px），max-width 是 100%。
    // flex 列里 mx-auto 不再 stretch；只有 max-width 时短内容会收缩。
    // width 指定为 --chat-col 后，短对话也取阅读列宽，父级更窄时才被 max-w-full 截住。这就是拉满。
    const utilities = document.createElement('style');
    utilities.textContent = [
      '.\\[width\\:var\\(--chat-col\\)\\]{width:var(--chat-col)}',
      '.max-w-full{max-width:100%}',
    ].join('');
    document.head.appendChild(utilities);
    try {
      const specified = getComputedStyle(column);
      expect(specified.width).toBe('var(--chat-col)');
      expect(specified.maxWidth).toBe('100%');
      expect(specified.maxWidth).not.toContain('--chat-col');
      expect(column.style.width).toBe('');
      expect(column.style.maxWidth).toBe('');
    } finally {
      utilities.remove();
    }
  });

  it('会话列表加载中骨架 aria-busy，common.loading 用名字滤出 status', async () => {
    server.use(
      http.get(LIST, async ({ request }) => {
        if (new URL(request.url).searchParams.get('type') !== 'chat') return;
        await delay('infinite');
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    nav.pathname = '/chat';
    nav.reset();
    renderWithProviders(
      <div>
        <span role="status">别的状态</span>
        <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />
      </div>,
    );
    const skeleton = await screen.findByTestId('conv-list-skeleton');
    expect(skeleton.getAttribute('aria-busy')).toBe('true');
    expect(screen.getAllByRole('status').length).toBeGreaterThan(1);
    const status = screen.getByRole('status', { name: COPY['common.loading'] });
    expect(skeleton.contains(status)).toBe(true);
    expect(status.getAttribute('data-copy-key')).toBe('common.loading');
    expect(status.textContent).toBe(COPY['common.loading']);
  });
});
