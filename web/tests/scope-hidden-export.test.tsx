// @vitest-environment jsdom
/**
 * Q7-14: F14 Markdown export stays hidden on knowledge and prep in frontend phase 1.
 * A6 check-scope flags PDF export only. These cases render the pages and watch the fetch mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { remember } from '@/components/prep/model';
import { mockPrep } from '@/mocks/fe-a-prep';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { renderWithProviders } from './components/render-with-providers';

/** 编辑页要等 /me 才离开骨架。虚构账号，不是真实简历。 */
const ME = {
  id: 'u-demo',
  email: 'old@example.com',
  nickname: null,
  avatar_url: null,
  target_roles: ['dw'],
  onboarded: true,
  created_at: '2026-10-23T09:00:00Z',
};

const nav = vi.hoisted(() => ({
  path: '/knowledge',
  search: '',
  params: {} as Record<string, string>,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
  useParams: () => nav.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));

import KnowledgePage from '@/app/knowledge/page';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import KnowledgeSearchPage from '@/app/knowledge/search/page';
import KnowledgeEntryPage from '@/app/knowledge/entries/[id]/page';
import KnowledgeEditPage from '@/app/knowledge/entries/[id]/edit/page';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import PrepPage from '@/app/prep/page';
import PrepMatchPage from '@/app/prep/match/page';
import PrepQuestionsPage from '@/app/prep/questions/page';
import PrepStatesPage from '@/app/prep/states/page';

const EXPORT_WORD = /export|导出/i;
const EXPORT_API = /\/api\/v1\/exports(?:[/?#]|$)/;

let calls: string[] = [];
let patched: typeof fetch;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function exportCalls() {
  return calls.filter((url) => EXPORT_API.test(url));
}

/** Enabled button / link / menuitem whose label or href refers to export. */
function exportControls() {
  const hits: string[] = [];
  for (const role of ['button', 'link', 'menuitem'] as const) {
    for (const el of screen.queryAllByRole(role)) {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
      const label = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.textContent ?? ''}`;
      const href = el.getAttribute('href') ?? '';
      if (EXPORT_WORD.test(label) || EXPORT_WORD.test(href)) {
        hits.push(`${role} ${label.trim()} href=${href}`);
      }
    }
  }
  return hits;
}

function assertExportHidden() {
  const hits = exportControls();
  const urls = exportCalls();
  expect(hits, hits.join('\n')).toEqual([]);
  expect(urls, urls.join('\n')).toEqual([]);
}

function entryId() {
  const id = mockKnowledge.state.entries.find((e) => e.id && !e.deleted)?.id;
  if (!id) throw new Error('knowledge fixture has no entry');
  return id;
}

function seedCard() {
  return mockPrep.seed({
    title: '虚构数仓岗',
    company: '虚构数仓组',
    plan: {
      checklist: [{ id: 'item-demo', text: '补一条维度建模笔记', done: false }],
    },
  });
}

beforeEach(() => {
  nav.path = '/knowledge';
  nav.search = '';
  nav.params = {};
  server.use(http.get('*/api/v1/me', () => HttpResponse.json(ME)));
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  patched = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(requestUrl(input));
    return patched(input, init);
  }) as typeof fetch;
  mockKnowledge.reset();
});

afterEach(() => {
  globalThis.fetch = patched;
  localStorage.clear();
  sessionStorage.clear();
  cleanup();
});

describe('Q7-14 F14 export hidden on knowledge and prep', () => {
  it('Q7-14 knowledge list: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/knowledge';
    renderWithProviders(
      <KnowledgeShell>
        <KnowledgePage />
      </KnowledgeShell>,
    );
    expect(await screen.findByTestId('entry-card')).toBeTruthy();
    expect(await screen.findByTestId('space-nav')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 knowledge search: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/knowledge/search';
    nav.search = 'q=星型';
    renderWithProviders(
      <KnowledgeShell>
        <KnowledgeSearchPage />
      </KnowledgeShell>,
    );
    expect(await screen.findByTestId('search-hit')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 knowledge new: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/knowledge/new';
    nav.search =
      'space_id=space-demo&category_id=cat-demo&job_card_id=card-demo&checklist_item_id=item-demo';
    renderWithProviders(
      <KnowledgeShell>
        <KnowledgeNewPage />
      </KnowledgeShell>,
    );
    expect(await screen.findByTestId('prefill-card')).toHaveProperty('textContent', 'card-demo');
    assertExportHidden();
  });

  it('Q7-14 knowledge entry: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/knowledge/entries/demo';
    nav.params = { id: entryId() };
    renderWithProviders(
      <KnowledgeShell>
        <KnowledgeEntryPage />
      </KnowledgeShell>,
    );
    expect(await screen.findByTestId('detail-title')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 knowledge edit: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/knowledge/entries/demo/edit';
    nav.params = { id: entryId() };
    renderWithProviders(
      <KnowledgeShell>
        <KnowledgeEditPage />
      </KnowledgeShell>,
    );
    expect(await screen.findByTestId('title')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 prep analysis: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/prep';
    const card = seedCard();
    remember(card.id!);
    renderWithProviders(<PrepPage />);
    expect(await screen.findByText('虚构数仓岗')).toBeTruthy();
    expect(await screen.findByTestId('card-stage')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 prep match: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/prep/match';
    const card = seedCard();
    remember(card.id!);
    renderWithProviders(<PrepMatchPage />);
    expect(await screen.findByText('虚构数仓岗')).toBeTruthy();
    expect(await screen.findByRole('link', { name: '去补笔记' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    assertExportHidden();
  });

  it('Q7-14 prep questions: no clickable export control and no /api/v1/exports call', () => {
    nav.path = '/prep/questions';
    let thrown: unknown;
    // redirect() ends the page before it returns elements, so the route is not a JSX component.
    function QuestionsRoute() {
      PrepQuestionsPage();
      return <span data-testid="questions-rendered" />;
    }
    try {
      renderWithProviders(<QuestionsRoute />);
    } catch (e) {
      thrown = e;
    }
    const digest = (thrown as { digest?: string } | undefined)?.digest ?? '';
    expect(digest).toContain('/prep');
    expect(digest).not.toMatch(EXPORT_WORD);
    expect(screen.queryByTestId('questions-rendered')).toBeNull();
    assertExportHidden();
  });

  it('Q7-14 prep states: no clickable export control and no /api/v1/exports call', async () => {
    nav.path = '/prep/states';
    renderWithProviders(<PrepStatesPage />);
    expect(await screen.findByRole('heading', { name: '面试准备状态' })).toBeTruthy();
    expect(screen.getAllByTestId('prep-cell')).toHaveLength(30);
    assertExportHidden();
  });
});
