// @vitest-environment jsdom
/**
 * §5 首屏：读书页不静态引入 components/ppt/*。
 * PptPanel 经 next/dynamic（ssr: false）在点「制作 PPT」后才挂上。
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { nav } from '../chat-nav';
import { setViewport } from '../narrow';
import { renderWithProviders } from './render-with-providers';

const gate = vi.hoisted(() => ({ ppt: 0 }));

const captured = vi.hoisted(() => ({
  calls: [] as Array<{
    loader: () => Promise<unknown>;
    options?: { ssr?: boolean; loading?: (props: { isLoading?: boolean }) => unknown };
  }>,
}));

vi.mock('next/dynamic', () => ({
  default: (
    loader: () => Promise<unknown>,
    options?: { ssr?: boolean; loading?: (props: { isLoading?: boolean }) => unknown },
  ) => {
    captured.calls.push({ loader, options });
    return function LazyPptStub(props: { conversationId?: string; bookTitle?: string }) {
      return (
        <div
          data-testid="ppt-panel"
          data-lazy-ppt="1"
          data-conversation={props.conversationId ?? ''}
          data-book={props.bookTitle ?? ''}
        />
      );
    };
  },
}));

vi.mock('@/components/ppt/PptPanel', () => {
  gate.ppt += 1;
  return {
    PptPanel: function PptPanel() {
      return null;
    },
  };
});

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const SCREEN = path.resolve(__dirname, '../../src/app/reading/_components/ReadingScreen.tsx');
const ENTRY_BODY = path.resolve(__dirname, '../../src/components/knowledge/EntryBody.tsx');
const DEFAULT_WIDTH = window.innerWidth;

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  setViewport(1600);
});

afterEach(() => {
  cleanup();
  setViewport(DEFAULT_WIDTH);
});

describe('读书首屏懒加载 PPT', () => {
  it('AC-G-4 读书首屏不静态引入 components/ppt，next/dynamic 指向 PptPanel 且 ssr 关闭', async () => {
    const src = fs.readFileSync(SCREEN, 'utf8');
    expect(src).not.toMatch(/from\s+['"]@\/components\/ppt\//);
    expect(src).toMatch(/import\(['"]@\/components\/ppt\/PptPanel['"]\)/);
    expect(src).not.toMatch(/@\/components\/ppt\/(?!PptPanel['"])/);

    expect(gate.ppt).toBe(0);
    expect(captured.calls).toHaveLength(1);
    const call = captured.calls[0];
    expect(call?.options?.ssr).toBe(false);

    const loading = call?.options?.loading?.({ isLoading: true });
    const shown = render(<>{loading}</>);
    expect(shown.getByText(t('common.loading')).getAttribute('data-copy-key')).toBe(
      'common.loading',
    );
    shown.unmount();

    const loaded = await call?.loader();
    const real = await import('@/components/ppt/PptPanel');
    expect(gate.ppt).toBe(1);
    expect(loaded).toBe(real.PptPanel);

    renderWithProviders(<ReadingScreen />);
    expect((await screen.findAllByText(t('reading.empty'))).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
  });

  it('点制作 PPT 后挂上懒加载面板', async () => {
    const created = await createConversation({ type: 'reading', book_title: '深度工作' });
    nav.reset(`c=${created.id}`);
    renderWithProviders(<ReadingScreen />);
    expect(await screen.findByRole('heading', { name: '《深度工作》' })).toBeTruthy();
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '制作 PPT' }));
    const panel = await screen.findByTestId('ppt-panel');
    expect(panel.getAttribute('data-lazy-ppt')).toBe('1');
    expect(panel.getAttribute('data-conversation')).toBe(created.id);
    expect(panel.getAttribute('data-book')).toBe('深度工作');
    expect(screen.getByTestId('scope-card')).toBeTruthy();
  });

  it('详解 Markdown 调用点不静态引入，走 next/dynamic 且 ssr 关闭', () => {
    const src = fs.readFileSync(ENTRY_BODY, 'utf8');
    expect(src).not.toMatch(/from\s+['"]@\/components\/ui\/Markdown['"]/);
    expect(src).toMatch(/import\(['"]@\/components\/ui\/Markdown['"]\)/);
    expect(src).toMatch(/ssr:\s*false/);
    expect(src).toMatch(/common\.loading/);
  });
});
