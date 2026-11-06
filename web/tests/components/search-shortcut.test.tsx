// @vitest-environment jsdom
/**
 * C7d/Q3-03 残留：登录后 AppShell 的 Ctrl+K / Cmd+K 打开检索。
 * search-debounce.test.tsx 曾声明不实现 Cmd-K / Ctrl-K（Q18-02 只做 300ms）。
 * 本文件补那条快捷键。不改检索 API，不改 debounce。
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({
  path: '/chat',
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: vi.fn(), prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell } from '@/components/shell/AppShell';
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

afterEach(() => {
  cleanup();
  nav.path = '/chat';
  nav.push.mockClear();
});

function renderShell(children: ReactNode = <p>主区</p>) {
  return renderWithProviders(<AppShell showAccount={false}>{children}</AppShell>);
}

function keydown(target: EventTarget, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key: 'k',
    code: 'KeyK',
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('C7d/Q3-03 Ctrl+K / Cmd+K 打开检索', () => {
  it('Ctrl+KeyK 从对话页推进到 /knowledge/search，并拦住浏览器默认', () => {
    renderShell();
    const event = keydown(window, { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/knowledge/search');
  });

  it('Cmd+KeyK（metaKey）同样打开检索', () => {
    renderShell();
    const event = keydown(window, { metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/knowledge/search');
  });

  it('已在检索页时聚焦检索框，不再 push', () => {
    nav.path = '/knowledge/search';
    renderShell(<SearchScreen />);
    const input = screen.getByTestId('search-input');
    const event = keydown(window, { metaKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(nav.push).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('检索页里焦点在筛选上时，Ctrl+K 把焦点收回到检索框', () => {
    nav.path = '/knowledge/search';
    renderShell(<SearchScreen />);
    const input = screen.getByTestId('search-input');
    const mode = screen.getByTestId('search-mode');
    mode.focus();
    const event = keydown(mode, { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(nav.push).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('文本输入框里不拦截 Ctrl+K', () => {
    renderShell(<input aria-label="标题" />);
    const field = screen.getByRole('textbox', { name: '标题' });
    const event = keydown(field, { ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('检索框自己持有焦点时不抢键', () => {
    nav.path = '/knowledge/search';
    renderShell(<SearchScreen />);
    const input = screen.getByTestId('search-input');
    input.focus();
    const event = keydown(input, { ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(nav.push).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('多行输入里不拦截 Cmd+K', () => {
    renderShell(<textarea aria-label="正文" />);
    const field = screen.getByRole('textbox', { name: '正文' });
    const event = keydown(field, { metaKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('contenteditable 里不拦截 Ctrl+K，子节点也不拦截', () => {
    renderShell(<div contentEditable="true" role="textbox" aria-label="笔记" />);
    const field = screen.getByRole('textbox', { name: '笔记' });
    const child = document.createElement('span');
    field.appendChild(child);
    const onField = keydown(field, { ctrlKey: true });
    expect(onField.defaultPrevented).toBe(false);
    const onChild = keydown(child, { metaKey: true });
    expect(onChild.defaultPrevented).toBe(false);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('按钮上的 Ctrl+K 仍然打开检索', () => {
    renderShell(<button type="button">保存</button>);
    const button = screen.getByRole('button', { name: '保存' });
    keydown(button, { ctrlKey: true });
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/knowledge/search');
  });

  it('没有修饰键、不是 KeyK、带 Shift 或 Alt、以及按住重复，都不打开检索', () => {
    renderShell();
    keydown(window, {});
    keydown(window, { ctrlKey: true, code: 'KeyJ', key: 'j' });
    keydown(window, { ctrlKey: true, shiftKey: true });
    keydown(window, { metaKey: true, altKey: true });
    keydown(window, { ctrlKey: true, repeat: true });
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('两个外壳同时在时只推进一次；卸掉后挂的那个，先挂的仍响应', () => {
    renderShell(<p>甲</p>);
    const second = renderShell(<p>乙</p>);
    keydown(window, { ctrlKey: true });
    expect(nav.push).toHaveBeenCalledTimes(1);
    nav.push.mockClear();
    second.unmount();
    keydown(window, { metaKey: true });
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/knowledge/search');
  });
});
