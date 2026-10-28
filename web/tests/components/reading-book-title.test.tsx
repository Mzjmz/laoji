// @vitest-environment jsdom
/** Q14-06：书名超过 50 个字用 conversation.book_title_too_long。按 Array.from 计数，一个 emoji 算 1 个字。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { t } from '@/lib/i18n';
import { mockChat } from '@/mocks/fe-b-chat';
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

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

/** error-codes.json / 附录 F 已有文案，不改表。 */
const BOOK_TITLE_TOO_LONG = '书名最多 50 个字';

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});
afterEach(() => cleanup());

async function openNew() {
  renderWithProviders(<ReadingScreen />);
  const s32 = (
    await screen.findByText('还没有读书会话，新建一个开始读书吧', {
      selector: '[data-cell="S32"] [data-copy-key="reading.empty"]',
    })
  ).closest('[data-cell="S32"]') as HTMLElement;
  fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
  return screen.findByRole('dialog');
}

function setTitle(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: '书名' }), { target: { value } });
}

describe('读书书名长度', () => {
  it('AC-11-1 AC-G-11 书名 51 个字显示附录 F 文案并带 data-copy-key，不创建会话', async () => {
    const dlg = await openNew();
    setTitle('书'.repeat(51));
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const alert = document.querySelector('[data-field="book_title"]');
    expect(alert?.textContent).toBe(BOOK_TITLE_TOO_LONG);
    expect(alert?.textContent).toBe(t('conversation.book_title_too_long'));
    expect(alert?.getAttribute('data-copy-key')).toBe('conversation.book_title_too_long');
    expect(mockChat.state.convs).toHaveLength(0);
    expect(within(dlg).getByRole('button', { name: '创建' })).toBeTruthy();
  });

  it('AC-11-1 AC-G-11 书名 50 个字可以创建会话', async () => {
    const dlg = await openNew();
    const title = '书'.repeat(50);
    expect(Array.from(title).length).toBe(50);
    setTitle(title);
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: `《${title}》` })).toBeTruthy();
    expect(mockChat.state.convs).toHaveLength(1);
    expect(mockChat.state.convs[0]?.book_title).toBe(title);
    expect(document.querySelector('[data-copy-key="conversation.book_title_too_long"]')).toBeNull();
  });

  it('AC-11-1 AC-G-11 书名按 Array.from 计数，一个 emoji 算 1 个字', async () => {
    const dlg = await openNew();
    const over = '😀'.repeat(51);
    expect(over.length).toBe(102);
    expect(Array.from(over).length).toBe(51);
    setTitle(over);
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const alert = document.querySelector('[data-field="book_title"]');
    expect(alert?.textContent).toBe(BOOK_TITLE_TOO_LONG);
    expect(alert?.getAttribute('data-copy-key')).toBe('conversation.book_title_too_long');
    expect(mockChat.state.convs).toHaveLength(0);

    const ok = '😀'.repeat(50);
    expect(ok.length).toBe(100);
    expect(Array.from(ok).length).toBe(50);
    setTitle(ok);
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('heading', { level: 1, name: `《${ok}》` })).toBeTruthy();
    expect(mockChat.state.convs).toHaveLength(1);
    expect(mockChat.state.convs[0]?.book_title).toBe(ok);
  });
});
