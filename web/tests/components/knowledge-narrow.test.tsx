// @vitest-environment jsdom
/** FE-7 P04：窄屏空间栏、问老己折进主区，列表无固定宽度。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KB_ASIDE_MIN, KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

describe('FE-7 P04 知识库窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-04-5 宽度 ${width}：空间栏与问老己折进主区，列表无固定宽度`, async () => {
      setViewport(width);
      renderWithProviders(
        <KnowledgeShell>
          <EntryList />
        </KnowledgeShell>,
      );
      const spaces = await screen.findByTestId('narrow-spaces');
      expect(spaces.getAttribute('data-narrow-fold')).toBe('1');
      expect(within(spaces).getByTestId('space-nav')).toBeTruthy();
      const rename = await within(spaces).findByRole('button', { name: '重命名 数据建模' });
      expect(rename.className).toContain('h-11');
      expect(rename.className).toContain('w-11');
      const ask = screen.getByTestId('narrow-ask');
      expect(within(ask).getByRole('heading', { name: '问老己' })).toBeTruthy();
      expect(screen.getAllByTestId('space-nav')).toHaveLength(1);
      const page = document.querySelector('[data-page="P04"]');
      assertNarrow(page);
      const title = (await screen.findByTestId('entry-card')).querySelector('a');
      expect(title?.className).toContain('break-words');
      assertNoFixedWidth();
    });
  }

  it('1280 与 1599：问老己在主区底部折叠栏，壳右栏没有 AskPanel', async () => {
    for (const width of [1280, KB_ASIDE_MIN - 1]) {
      setViewport(width);
      renderWithProviders(
        <KnowledgeShell>
          <EntryList />
        </KnowledgeShell>,
      );
      const ask = await screen.findByTestId('narrow-ask');
      const page = await screen.findByTestId('entry-card');
      const fold = within(ask).getByRole('button', { name: '问老己' });
      expect(fold.className).toContain('h-10');
      expect(fold.getAttribute('aria-expanded')).toBe('false');
      const list = page.closest('[data-page="P04"]');
      expect(list).toBeTruthy();
      expect(list!.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.querySelector('aside.w-80')).toBeNull();
      fireEvent.click(fold);
      expect(fold.getAttribute('aria-expanded')).toBe('true');
      expect(within(ask).getByRole('heading', { name: '问老己' })).toBeTruthy();
      cleanup();
    }
  });

  it.each([KB_ASIDE_MIN, 1920])('%s：问老己在壳右栏，主区没有折叠栏', async (width) => {
    setViewport(width);
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    expect(screen.queryByTestId('narrow-ask')).toBeNull();
    const aside = await screen.findByRole('heading', { name: '问老己' });
    expect(aside.closest('aside')?.className).toContain('w-80');
  });
});
