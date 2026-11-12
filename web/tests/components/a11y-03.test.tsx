// @vitest-environment jsdom
/** A11Y-03：窄屏 PPT 折叠栏 aria-controls；新建读书会话书名错误挂到输入框。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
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

const DEFAULT_WIDTH = window.innerWidth;

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  mockPpt.reset();
  server.use(...pptHandlers);
});

afterEach(() => {
  cleanup();
  setViewport(DEFAULT_WIDTH);
});

function describedText(el: HTMLElement) {
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join('');
}

describe('A11Y-03 读书页', () => {
  it('窄于 1600 时 narrow-ppt 按钮 aria-controls 指向存在的区域，aria-expanded 随点击切换', async () => {
    setViewport(1280);
    const created = await createConversation({ type: 'reading', book_title: '深度工作' });
    nav.reset(`c=${created.id}`);
    renderWithProviders(<ReadingScreen />);
    fireEvent.click(await screen.findByRole('button', { name: '制作 PPT' }));
    const fold = await screen.findByTestId('narrow-ppt');
    const button = within(fold).getByRole('button', { name: '制作 PPT' });
    const region = () => document.getElementById(button.getAttribute('aria-controls') ?? '');

    expect(region()).toBeTruthy();
    expect(fold.contains(region()!)).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(region()!.hasAttribute('hidden')).toBe(true);
    expect(screen.queryByTestId('ppt-panel')).toBeNull();

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(region()!.hasAttribute('hidden')).toBe(false);
    expect(region()!.contains(await screen.findByTestId('ppt-panel'))).toBe(true);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(region()).toBeTruthy();
    expect(region()!.hasAttribute('hidden')).toBe(true);
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
  });

  it('书名空提交后输入框 aria-invalid，aria-describedby 指向错误文案', async () => {
    setViewport(1280);
    renderWithProviders(<ReadingScreen />);
    const copy = await screen.findByText('还没有读书会话，新建一个开始读书吧', {
      selector: '[data-cell="S32"] [data-copy-key="reading.empty"]',
    });
    const s32 = copy.closest('[data-cell="S32"]') as HTMLElement;
    fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
    const dlg = await screen.findByRole('dialog', { name: '新建读书会话' });
    const book = within(dlg).getByRole('textbox', { name: '书名' });
    expect(book.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(book.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(book)).toContain('书名不能为空');
  });

  it('作者超长时输入框 aria-invalid，aria-describedby 指向作者错误文案', async () => {
    setViewport(1280);
    renderWithProviders(<ReadingScreen />);
    const copy = await screen.findByText('还没有读书会话，新建一个开始读书吧', {
      selector: '[data-cell="S32"] [data-copy-key="reading.empty"]',
    });
    const s32 = copy.closest('[data-cell="S32"]') as HTMLElement;
    fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
    const dlg = await screen.findByRole('dialog', { name: '新建读书会话' });
    const book = within(dlg).getByRole('textbox', { name: '书名' });
    const author = within(dlg).getByRole('textbox', { name: '作者' });
    fireEvent.change(book, { target: { value: '深度工作' } });
    fireEvent.change(author, { target: { value: '甲'.repeat(51) } });
    expect(author.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(author.getAttribute('aria-invalid')).toBe('true');
    expect(book.getAttribute('aria-invalid')).not.toBe('true');
    const errId = author.getAttribute('aria-describedby');
    const err = document.getElementById(errId ?? '');
    expect(err?.getAttribute('data-field')).toBe('book_author');
    expect(err?.getAttribute('data-copy-key')).toBe('conversation.book_author_too_long');
    expect(err?.textContent).toBe(t('conversation.book_author_too_long'));
  });
});
