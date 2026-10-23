// @vitest-environment jsdom
/** FE-7 P07：检索条在窄屏每项占满一行。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/search',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

describe('FE-7 P07 检索窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-07-1 宽度 ${width}：搜索框和筛选项无固定宽度，窄屏各自占满一行`, () => {
      setViewport(width);
      renderWithProviders(<SearchScreen />);
      assertNarrow(document.querySelector('[data-page="P07"]'));
      expect(screen.getByTestId('search-input').className).toContain('basis-full');
      const mode = screen.getByTestId('search-mode');
      const space = screen.getByTestId('search-space');
      expect(mode.className).toContain('w-full');
      expect(mode.className).toContain('max-w-full');
      expect(space.className).toContain('w-full');
      expect(screen.getByTestId('search-submit').className).toContain('min-h-11');
      assertNoFixedWidth();
    });
  }
});
