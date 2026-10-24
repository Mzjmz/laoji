// @vitest-environment jsdom
/**
 * Q7-13: rendered data-copy-key on the merged pages (login, onboarding,
 * knowledge list, knowledge detail, prep). Each value must be a key of
 * web/src/lib/generated/error-map.ts. A miss names the page and the key.
 * category.name_exists and entry.limit must not be rendered.
 * This file does not scan t() literals.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './components/render-with-providers';

const nav = vi.hoisted(() => ({
  path: '/',
  search: '',
  params: {} as Record<string, string>,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
  useParams: () => nav.params,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import LoginPage from '@/app/login/page';
import OnboardingPage from '@/app/onboarding/page';
import KnowledgePage from '@/app/knowledge/page';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import EntryDetailPage from '@/app/knowledge/entries/[id]/page';
import PrepPage from '@/app/prep/page';

const BANNED = new Set(['category.name_exists', 'entry.limit']);

function renderedKeys(): string[] {
  return [...document.querySelectorAll('[data-copy-key]')].map(
    (el) => el.getAttribute('data-copy-key') ?? '',
  );
}

/** 缺失时的失败信息带「页面 + key」。 */
function report(page: string, keys: string[]): string {
  return keys.map((k) => `${page} + ${k}`).join(', ');
}

function assertKnown(page: string, keys: string[]) {
  const unknown = [...new Set(keys.filter((k) => !(k in COPY)))];
  expect(unknown, report(page, unknown)).toEqual([]);
}

function assertNotBanned(page: string, keys: string[]) {
  const hit = [...new Set(keys.filter((k) => BANNED.has(k)))];
  expect(hit, report(page, hit)).toEqual([]);
}

afterEach(() => {
  cleanup();
  nav.path = '/';
  nav.search = '';
  nav.params = {};
});

async function renderLogin(): Promise<string[]> {
  nav.path = '/login';
  renderWithProviders(<LoginPage />);
  await screen.findByTestId('email-login');
  return renderedKeys();
}

async function renderOnboarding(): Promise<string[]> {
  nav.path = '/onboarding';
  renderWithProviders(<OnboardingPage />);
  await screen.findByTestId('onboarding-confirm');
  return renderedKeys();
}

async function renderKnowledgeList(): Promise<string[]> {
  nav.path = '/knowledge';
  renderWithProviders(
    <KnowledgeShell>
      <KnowledgePage />
    </KnowledgeShell>,
  );
  await screen.findByTestId('entry-card');
  return renderedKeys();
}

async function renderKnowledgeDetail(): Promise<string[]> {
  mockKnowledge.reset();
  const id = mockKnowledge.state.entries[0]!.id!;
  nav.path = `/knowledge/entries/${id}`;
  nav.params = { id };
  renderWithProviders(
    <KnowledgeShell>
      <EntryDetailPage />
    </KnowledgeShell>,
  );
  await screen.findByTestId('detail-content');
  return renderedKeys();
}

async function renderPrep(): Promise<string[]> {
  nav.path = '/prep';
  renderWithProviders(<PrepPage />);
  await screen.findByTestId('empty-cards');
  return renderedKeys();
}

describe('Q7-13 已合并页面的 data-copy-key', () => {
  it('login：每个 data-copy-key 都是 error-map 的 key，缺失时报告页面和 key', async () => {
    assertKnown('login', await renderLogin());
  });
  it('login：渲染结果没有 category.name_exists 或 entry.limit', async () => {
    assertNotBanned('login', await renderLogin());
  });

  it('onboarding：每个 data-copy-key 都是 error-map 的 key，缺失时报告页面和 key', async () => {
    assertKnown('onboarding', await renderOnboarding());
  });
  it('onboarding：渲染结果没有 category.name_exists 或 entry.limit', async () => {
    assertNotBanned('onboarding', await renderOnboarding());
  });

  it('knowledge list：每个 data-copy-key 都是 error-map 的 key，缺失时报告页面和 key', async () => {
    assertKnown('knowledge list', await renderKnowledgeList());
  });
  it('knowledge list：渲染结果没有 category.name_exists 或 entry.limit', async () => {
    assertNotBanned('knowledge list', await renderKnowledgeList());
  });

  it('knowledge detail：每个 data-copy-key 都是 error-map 的 key，缺失时报告页面和 key', async () => {
    assertKnown('knowledge detail', await renderKnowledgeDetail());
  });
  it('knowledge detail：渲染结果没有 category.name_exists 或 entry.limit', async () => {
    assertNotBanned('knowledge detail', await renderKnowledgeDetail());
  });

  it('prep：每个 data-copy-key 都是 error-map 的 key，缺失时报告页面和 key', async () => {
    assertKnown('prep', await renderPrep());
  });
  it('prep：渲染结果没有 category.name_exists 或 entry.limit', async () => {
    assertNotBanned('prep', await renderPrep());
  });
});
