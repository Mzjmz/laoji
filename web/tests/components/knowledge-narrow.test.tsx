// @vitest-environment jsdom
/** FE-7 P04：窄屏空间栏、问老己折进主区，列表无固定宽度。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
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
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';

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
      const renames = await within(spaces).findAllByRole('button', { name: /重命名/ });
      const rename = renames[0]!;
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
});
