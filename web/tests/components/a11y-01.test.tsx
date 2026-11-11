// @vitest-environment jsdom
/** A11Y-01：空库导出原因、问老己折叠、面包屑地标、菜单删除原因在菜单外。 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
import { mockPrep } from '@/mocks/fe-a-prep';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';
import { setViewport } from '../narrow';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useParams: () => ({}),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { ExportPanel } from '@/components/settings/ExportPanel';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { PrepApp } from '@/components/prep/PrepApp';

const SPACE = '11111111-1111-4111-8111-111111111111';

function listed(items: { title: string }[]) {
  server.use(
    http.get('*/api/v1/spaces', () =>
      HttpResponse.json([{ id: SPACE, name: '库', entry_count: items.length }]),
    ),
    http.get('*/api/v1/entries', () => HttpResponse.json({ items, next_cursor: null })),
  );
}

function shell() {
  return renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
}

beforeEach(() => {
  setViewport(1280);
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(cleanup);

describe('A11Y-01', () => {
  it('空库 aria-describedby 指向 export.empty，非空不挂', async () => {
    const button = () => screen.getByRole('button', { name: '导出' }) as HTMLButtonElement;
    listed([]);
    const view = renderWithProviders(<ExportPanel />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="export.empty"]')?.textContent).toBe(
        t('export.empty'),
      ),
    );
    expect(button().disabled).toBe(true);
    expect(
      document.getElementById(button().getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(t('export.empty'));
    view.unmount();
    listed([{ title: '有' }]);
    renderWithProviders(<ExportPanel />);
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(button().hasAttribute('aria-describedby')).toBe(false);
  });

  it('aria-controls 等于区域 id，点击切换 aria-expanded', async () => {
    shell();
    const ask = await screen.findByTestId('narrow-ask');
    const fold = within(ask).getByRole('button', { name: '问老己' });
    const region = document.getElementById(fold.getAttribute('aria-controls') ?? '');
    expect(Boolean(region && ask.contains(region))).toBe(true);
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(fold.getAttribute('aria-controls')).toBe(region!.id);
  });

  it('面包屑是当前位置导航地标', async () => {
    shell();
    const crumb = await screen.findByRole('navigation', { name: '当前位置' });
    expect(crumb.getAttribute('data-testid')).toBe('kb-crumb');
    expect(crumb.className).toBe('min-w-0 break-words text-xs text-fg-3');
  });

  it('菜单内不含删除原因，aria-describedby 指向菜单外', async () => {
    const card = mockPrep.seed({
      title: '生成中',
      phase: 'running',
      analyze_status: 'generating',
      progress: 0,
      step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    });
    renderWithProviders(<PrepApp pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId(`menu-${card.id}`));
    const menu = await screen.findByRole('menu');
    const reason = document.getElementById(
      within(menu).getByRole('button', { name: '删除' }).getAttribute('aria-describedby') ?? '',
    );
    expect((menu.textContent ?? '').includes(t('prep.task_in_progress'))).toBe(false);
    expect(reason?.textContent).toBe(t('prep.task_in_progress'));
    expect(menu.contains(reason!)).toBe(false);
  });
});
