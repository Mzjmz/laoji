// @vitest-environment jsdom
/** FE-7 P05：详情侧栏在窄屏改为上下堆叠，编辑页无固定宽度。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
let entryId = '';

beforeEach(() => {
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  entryId = mockKnowledge.state.entries[0]!.id!;
});
afterEach(() => cleanup());

describe('FE-7 P05 条目窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-05-1 宽度 ${width}：详情与编辑无固定宽度，标题为空不能保存`, async () => {
      setViewport(width);
      renderWithProviders(<EntryDetail entryId={entryId} />);
      const title = await screen.findByTestId('detail-title');
      expect(title.className).toContain('break-words');
      const article = document.querySelector('[data-page="P05-detail"]');
      assertNarrow(article);
      expect(article?.className).toContain('flex-col');
      expect(article?.className).toContain('lg:flex-row');
      const aside = article?.querySelector('aside');
      expect(aside?.className).toContain('w-full');
      expect(aside?.className).toContain('lg:w-64');
      expect(aside?.className).toContain('lg:shrink-0');
      expect(article?.firstElementChild?.className).toContain('flex-1');
      expect(article?.firstElementChild?.className).toContain('min-w-0');
      assertNoFixedWidth();
      cleanup();

      setViewport(width);
      renderWithProviders(<EntryEditor entryId={entryId} />);
      const input = await screen.findByTestId('title');
      fireEvent.change(input, { target: { value: '' } });
      expect((screen.getByTestId('save') as HTMLButtonElement).disabled).toBe(true);
      assertNarrow(document.querySelector('[data-page="P05-edit"]'));
      expect(screen.getByText('编辑 Markdown').className).toContain('min-h-11');
      assertNoFixedWidth();
    });
  }
});
