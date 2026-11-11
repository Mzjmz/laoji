// @vitest-environment jsdom
/** UX93-02 读书整页栅格：列表 280、内容列 --chat-col 居中、PPT 从 1600 起并排。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { nav } from '../chat-nav';
import { assertNoFixedWidth, setViewport } from '../narrow';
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

async function openBook() {
  const created = await createConversation({ type: 'reading', book_title: '深度工作' });
  nav.reset(`c=${created.id}`);
  renderWithProviders(<ReadingScreen />);
  expect(await screen.findByRole('heading', { level: 1, name: '《深度工作》' })).toBeTruthy();
  return created;
}

function readingCol() {
  return screen.getByTestId('reading-col');
}

describe('读书整页栅格', () => {
  it('1280 未开 PPT：列表 280，内容列有 --chat-col 与 mx-auto，输入框在列底', async () => {
    setViewport(1280);
    await openBook();
    const list = screen.getByTestId('conv-list');
    expect(list.closest('section')?.getAttribute('style')).toContain('--shell-chat-list');
    const col = readingCol();
    expect(col.className).toContain('mx-auto');
    expect(col.className).toContain('--chat-col');
    expect(col.className).toContain('flex-col');
    expect(col.className).toContain('flex-1');
    const composer = screen.getByTestId('composer');
    const disclaimer = col.querySelector('[data-copy-key="ai.disclaimer"]');
    expect(col.contains(composer)).toBe(true);
    expect(disclaimer).toBeTruthy();
    expect(
      disclaimer!.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(composer.closest('.mt-auto')).toBeTruthy();
    expect(screen.queryByTestId('narrow-ppt')).toBeNull();
    expect(document.querySelector('aside.w-80')).toBeNull();
    expect(screen.getByRole('textbox', { name: '说说你的想法…' })).toBeTruthy();
  });

  it('1280 打开 PPT：内容列上方有折叠栏，壳右栏没有面板，内容列仍是 --chat-col', async () => {
    setViewport(1280);
    await openBook();
    fireEvent.click(screen.getByRole('button', { name: '制作 PPT' }));
    const fold = await screen.findByTestId('narrow-ppt');
    expect(fold.getAttribute('data-narrow-fold')).toBe('1');
    expect(fold.textContent).toContain('制作 PPT');
    expect(
      fold.compareDocumentPosition(readingCol()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
    expect(document.querySelector('aside.w-80')).toBeNull();
    expect(readingCol().className).toContain('--chat-col');
    expect(readingCol().className).toContain('mx-auto');
    fireEvent.click(fold.querySelector('button')!);
    const panel = await screen.findByTestId('ppt-panel');
    expect(fold.contains(panel)).toBe(true);
    expect(panel.closest('aside')).toBeNull();
  });

  it.each([1600, 1920])('%s 打开 PPT：右栏有面板，没有折叠栏', async (width) => {
    setViewport(width);
    await openBook();
    fireEvent.click(screen.getByRole('button', { name: '制作 PPT' }));
    const panel = await screen.findByTestId('ppt-panel');
    expect(panel.closest('aside')?.className).toContain('w-80');
    expect(screen.queryByTestId('narrow-ppt')).toBeNull();
    expect(readingCol().className).toContain('--chat-col');
    expect(readingCol().className).toContain('mx-auto');
  });

  it('1599 仍走折叠栏，1600 起并排', async () => {
    setViewport(1599);
    await openBook();
    fireEvent.click(screen.getByRole('button', { name: '制作 PPT' }));
    expect(await screen.findByTestId('narrow-ppt')).toBeTruthy();
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
    expect(document.querySelector('aside.w-80')).toBeNull();
  });

  it('360 内容列仍用 --chat-col，宽度类不把页面撑出屏', async () => {
    setViewport(360);
    await openBook();
    expect(screen.getByTestId('narrow-reading')).toBeTruthy();
    expect(readingCol().className).toContain('--chat-col');
    expect(readingCol().className).toContain('mx-auto');
    expect(readingCol().className).toContain('max-w-full');
    assertNoFixedWidth();
  });
});
