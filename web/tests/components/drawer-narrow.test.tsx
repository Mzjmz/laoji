// @vitest-environment jsdom
/** FE-7 P06：录入抽屉与 AI 对比在窄屏纵向排列，选择框不撑出固定宽度。 */
import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import type { OrganizeResult } from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { ComposerProvider, useComposer } from '@/app/knowledge/_components/composer';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { OrganizeCompare } from '@/app/knowledge/_components/OrganizeCompare';

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

function CompareHost() {
  const c = useComposer();
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    c.setSession({
      result: {
        items: [{ title: '甲', content_md: '乙' }],
        original_text: '原文',
        task_id: 'task-1',
      } as OrganizeResult,
      body: { source: { text: '原文' } },
      spaceId: 'space-1',
      text: '原文',
    });
  }, [c]);
  if (!c.session) return null;
  return <OrganizeCompare />;
}

describe('FE-7 P06 录入窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-06-1 宽度 ${width}：录入抽屉上下排列且无固定宽度`, async () => {
      setViewport(width);
      renderWithProviders(
        <KnowledgeShell>
          <EntryList />
        </KnowledgeShell>,
      );
      fireEvent.click(await screen.findByTestId('open-drawer'));
      const drawer = document.querySelector('[data-page="P06-drawer"]');
      assertNarrow(drawer);
      expect(drawer?.querySelector('[role="tablist"]')?.className).toContain('flex-wrap');
      expect(screen.getByTestId('tab-text').className).toContain('min-h-11');
      expect(screen.getByTestId('drawer-space').className).toContain('w-full');
      expect(screen.getByTestId('drawer-category').className).toContain('max-w-full');
      assertNoFixedWidth();
    });

    it(`AC-06-2 宽度 ${width}：AI 对比左右栏改为上下堆叠`, async () => {
      setViewport(width);
      renderWithProviders(
        <ComposerProvider>
          <CompareHost />
        </ComposerProvider>,
      );
      const section = (await screen.findByTestId('organize-items')).closest(
        '[data-page="P06-compare"]',
      );
      assertNarrow(section);
      const columns = screen.getByTestId('organize-columns');
      expect(columns.className).toContain('flex-col');
      expect(columns.className).toContain('lg:flex-row');
      expect(
        screen.getByRole('checkbox', { name: '选择第 1 条' }).closest('label')?.className,
      ).toContain('h-11');
      assertNoFixedWidth();
    });
  }
});
