// @vitest-environment jsdom
/**
 * Q6-14：P12 / P13 输入。
 * 窄屏会话抽屉开关、软键盘（visualViewport）不挡输入、Enter / Shift+Enter / 组字、超长禁用。
 * 不重复 chat-narrow / reading-narrow 的折叠结构和空态宽度，也不重复 chat-p12 的「1001/1000」文案。
 * jsdom 没有布局：键盘余量必须写在输入框祖先的内联样式上，测试才能看见。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { CHAT_MAX, NOTE_MAX, createConversation } from '@/lib/chat/api';
import { mockChat } from '@/mocks/fe-b-chat';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';
import { setViewport } from '../narrow';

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
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const savedWidth = window.innerWidth;
const savedHeight = window.innerHeight;
const savedViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: savedWidth,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: savedHeight,
  });
  if (savedViewport) Object.defineProperty(window, 'visualViewport', savedViewport);
});

function renderChat() {
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

async function renderReading() {
  const created = await createConversation({ type: 'reading', book_title: '深度工作' });
  nav.pathname = '/reading';
  nav.reset(`c=${created.id}`);
  renderWithProviders(<ReadingScreen />);
  await screen.findByRole('heading', { level: 1, name: '《深度工作》' });
}

function px(raw: string): number {
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

function translateLift(transform: string): number {
  const y = /translateY\(\s*(-?\d+(?:\.\d+)?)px\s*\)/.exec(transform);
  if (y) return -Number(y[1]);
  const d = /translate3d\(\s*[^,]+,\s*(-?\d+(?:\.\d+)?)px\s*,/.exec(transform);
  return d ? -Number(d[1]) : 0;
}

/** 输入框被抬离键盘的像素。认内联 padding / margin / bottom / translate / --keyboard-inset / data-keyboard-inset。 */
function keyboardLift(from: HTMLElement): number {
  let lift = 0;
  let node: HTMLElement | null = from;
  while (node) {
    lift = Math.max(
      lift,
      px(node.style.paddingBottom),
      px(node.style.marginBottom),
      px(node.style.bottom),
      translateLift(node.style.transform),
      px(node.style.getPropertyValue('--keyboard-inset')),
      px(node.dataset.keyboardInset ?? ''),
    );
    node = node.parentElement;
  }
  return lift;
}

function installVisualViewport(innerHeight: number) {
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: innerHeight,
  });
  const listeners = new Set<(ev: Event) => void>();
  const vv = {
    width: 390,
    height: innerHeight,
    offsetTop: 0,
    offsetLeft: 0,
    pageTop: 0,
    pageLeft: 0,
    scale: 1,
    addEventListener(type: string, fn: (ev: Event) => void) {
      if (type === 'resize' || type === 'scroll') listeners.add(fn);
    },
    removeEventListener(_type: string, fn: (ev: Event) => void) {
      listeners.delete(fn);
    },
  };
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: vv,
  });
  return {
    resize(height: number, offsetTop = 0) {
      vv.height = height;
      vv.offsetTop = offsetTop;
      vv.pageTop = offsetTop;
      listeners.forEach((fn) => fn(new Event('resize')));
      listeners.forEach((fn) => fn(new Event('scroll')));
    },
    overlap() {
      return Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    },
  };
}

function keydown(el: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });
}

describe('Q6-14 对话输入', () => {
  it('P12 窄屏：会话抽屉可打开再关闭', async () => {
    setViewport(390);
    renderChat();
    await screen.findByRole('textbox', { name: '继续说…' });
    const toggle = screen.getByRole('button', { name: /^会话$/ });
    fireEvent.click(toggle);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('h-full');
    expect(dialog.className).toContain('ml-auto');
    expect(within(dialog).getByTestId('conv-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dialog-overlay'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('conv-list')).toBeNull();
    expect(screen.getByRole('textbox', { name: '继续说…' })).toBeTruthy();
  });

  it('P13 窄屏：读书会话抽屉可打开再关闭', async () => {
    setViewport(390);
    nav.pathname = '/reading';
    renderWithProviders(<ReadingScreen />);
    await screen.findByRole('button', { name: '+ 新建读书会话' });
    const toggle = screen.getByRole('button', { name: /^读书会话$/ });
    fireEvent.click(toggle);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('h-full');
    expect(dialog.className).toContain('ml-auto');
    expect(within(dialog).getByTestId('conv-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dialog-overlay'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('conv-list')).toBeNull();
  });

  it('P12 软键盘升起后输入框留在 visualViewport 内，收起后余量为 0', async () => {
    setViewport(390);
    const vv = installVisualViewport(800);
    renderChat();
    const box = await screen.findByTestId('composer');
    vv.resize(480, 40);
    expect(vv.overlap()).toBe(280);
    expect(keyboardLift(box)).toBeGreaterThanOrEqual(vv.overlap());
    vv.resize(800, 0);
    expect(keyboardLift(box)).toBe(0);
  });

  it('P13 软键盘升起后输入框留在 visualViewport 内，收起后余量为 0', async () => {
    setViewport(390);
    const vv = installVisualViewport(800);
    await renderReading();
    const box = screen.getByTestId('composer');
    vv.resize(480, 40);
    expect(keyboardLift(box)).toBeGreaterThanOrEqual(vv.overlap());
    vv.resize(800, 0);
    expect(keyboardLift(box)).toBe(0);
  });

  it('Enter 发送；组字中的 Enter（isComposing）不发送', async () => {
    renderChat();
    const box = await screen.findByRole('textbox', { name: '继续说…' });
    fireEvent.change(box, { target: { value: '你好' } });
    const composing = keydown(box, { key: 'Enter', code: 'Enter', isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    await settle();
    expect(mockChat.state.convs).toHaveLength(0);
    expect(mockChat.state.messages).toHaveLength(0);
    expect((box as HTMLTextAreaElement).value).toBe('你好');

    const enter = keydown(box, { key: 'Enter', code: 'Enter' });
    expect(enter.defaultPrevented).toBe(true);
    await waitFor(() => expect(mockChat.state.lastSend?.content).toBe('你好'));
  });

  it('Shift+Enter 换行且不发送', async () => {
    renderChat();
    const box = (await screen.findByRole('textbox', { name: '继续说…' })) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '你好' } });
    const event = keydown(box, { key: 'Enter', code: 'Enter', shiftKey: true });
    await settle();
    expect(mockChat.state.messages).toHaveLength(0);
    const keptForBrowser = !event.defaultPrevented && box.value === '你好';
    const inserted = box.value === '你好\n' || box.value.startsWith('你好\n');
    expect(keptForBrowser || inserted).toBe(true);
    if (keptForBrowser) fireEvent.change(box, { target: { value: '你好\n世界' } });
    expect(box.value).toContain('\n');
    expect(mockChat.state.messages).toHaveLength(0);
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false);
  });

  it('Shift+Enter 不提交', async () => {
    renderChat();
    const box = await screen.findByRole('textbox', { name: '继续说…' });
    fireEvent.change(box, { target: { value: '你好' } });
    const event = keydown(box, { key: 'Enter', code: 'Enter', shiftKey: true });
    expect(event.defaultPrevented).toBe(false);
    await settle();
    expect(mockChat.state.lastSend).toBeNull();
    expect(mockChat.state.convs).toHaveLength(0);
    expect(mockChat.state.messages).toHaveLength(0);
  });

  it('P12 恰好 CHAT_MAX 可发送，超出后计数变红且发送禁用', async () => {
    renderChat();
    const box = await screen.findByRole('textbox', { name: '继续说…' });
    fireEvent.change(box, { target: { value: '字'.repeat(CHAT_MAX) } });
    const atLimit = screen.getByTestId('char-count');
    expect(atLimit.textContent).toBe(`${CHAT_MAX}/${CHAT_MAX}`);
    expect(atLimit.className).toContain('text-fg-3');
    expect(atLimit.className).not.toContain('text-pink-deep');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false);

    fireEvent.change(box, { target: { value: '字'.repeat(CHAT_MAX + 1) } });
    const over = screen.getByTestId('char-count');
    expect(over.className).toContain('text-pink-deep');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    expect(mockChat.state.messages).toHaveLength(0);
  });

  it('P13 恰好 NOTE_MAX 可发送，超出后计数变红且发送禁用', async () => {
    await renderReading();
    const box = screen.getByRole('textbox', { name: '说说你的想法…' });
    fireEvent.change(box, { target: { value: '字'.repeat(NOTE_MAX) } });
    const atLimit = screen.getByTestId('char-count');
    expect(atLimit.textContent).toBe(`${NOTE_MAX}/${NOTE_MAX}`);
    expect(atLimit.className).not.toContain('text-pink-deep');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false);

    fireEvent.change(box, { target: { value: '字'.repeat(NOTE_MAX + 1) } });
    const over = screen.getByTestId('char-count');
    expect(over.textContent).toBe(`${NOTE_MAX + 1}/${NOTE_MAX}`);
    expect(over.className).toContain('text-pink-deep');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    expect(mockChat.state.messages).toHaveLength(0);
  });

  it('计数与 CHAT_MAX 同一套码点：1000 个 emoji 未超限，计数不得报超限', async () => {
    renderChat();
    const box = await screen.findByRole('textbox', { name: '继续说…' });
    fireEvent.change(box, { target: { value: '😀'.repeat(CHAT_MAX) } });
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false);
    const count = screen.getByTestId('char-count');
    expect(count.textContent).toBe(`${CHAT_MAX}/${CHAT_MAX}`);
    expect(count.className).not.toContain('text-pink-deep');
  });

  it('P13 新建读书会话的笔记超过 NOTE_MAX 时不能创建', async () => {
    nav.pathname = '/reading';
    renderWithProviders(<ReadingScreen />);
    fireEvent.click(await screen.findByRole('button', { name: '+ 新建读书会话' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.change(within(dlg).getByRole('textbox', { name: '书名' }), {
      target: { value: '深度工作' },
    });
    fireEvent.change(within(dlg).getByRole('textbox', { name: '笔记' }), {
      target: { value: '字'.repeat(NOTE_MAX + 1) },
    });
    expect(within(dlg).getByTestId('char-count').className).toContain('text-pink-deep');
    expect(within(dlg).getByRole('button', { name: '创建' }).hasAttribute('disabled')).toBe(true);
    expect(mockChat.state.convs).toHaveLength(0);
  });

  it('超限门闩与 Textarea 计数对同一串 emoji 用同一个 n', async () => {
    renderChat();
    const box = await screen.findByRole('textbox', { name: '继续说…' });
    const value = '😀'.repeat(CHAT_MAX + 1);
    const n = Array.from(value).length;
    fireEvent.change(box, { target: { value } });
    const count = screen.getByTestId('char-count');
    expect(count.textContent).toBe(`${n}/${CHAT_MAX}`);
    expect(count.className).toContain(n > CHAT_MAX ? 'text-pink-deep' : 'text-fg-3');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(
      n > CHAT_MAX,
    );
  });
});
