// @vitest-environment jsdom
/** 录入抽屉：丢掉不在用户列表里的预填，按当前空间或岗位空间回退。 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge/new',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const uid = (n: string) => `00000000-0000-4000-8000-${n}`;
const READING = uid('000000000010');
const ROLE = uid('000000000011');
const CUSTOM = uid('000000000012');
const ROLE_CAT = uid('000000000021');
const OTHER_CAT = uid('000000000022');
const MISSING = uid('000000000099');

const space = (id: string, name: string, type: string, isSystem: boolean) => ({
  id,
  name,
  type,
  is_system: isSystem,
  entry_count: 0,
});
const spaces = [
  space(READING, '读书', 'reading', true),
  space(ROLE, '数据开发', 'role', false),
  space(CUSTOM, '自定义', 'custom', false),
];
const categories: Record<string, { id: string; space_id: string; name: string; sort: number }[]> = {
  [ROLE]: [{ id: ROLE_CAT, space_id: ROLE, name: 'Hive', sort: 0 }],
  [CUSTOM]: [{ id: OTHER_CAT, space_id: CUSTOM, name: '其他', sort: 0 }],
};

beforeEach(() => {
  search = new URLSearchParams();
  server.use(
    http.get('*/api/v1/spaces', () => HttpResponse.json(spaces)),
    http.get('*/api/v1/spaces/:spaceId/categories', ({ params }) =>
      HttpResponse.json(categories[String(params.spaceId)] ?? []),
    ),
    http.get('*/api/v1/me', () =>
      HttpResponse.json({ id: uid('0000000000a2'), email: 'old@example.com', onboarded: true }),
    ),
  );
});
afterEach(() => cleanup());

function renderNew() {
  return renderWithProviders(
    <KnowledgeShell>
      <KnowledgeNewPage />
    </KnowledgeShell>,
  );
}
const spaceValue = () => (screen.getByTestId('drawer-space') as HTMLSelectElement).value;
const categoryValue = () => (screen.getByTestId('drawer-category') as HTMLSelectElement).value;

describe('EntryDrawer 预填', () => {
  it('缺失的预填空间改用当前选中的知识库空间', async () => {
    search = new URLSearchParams({ space_id: MISSING, space: CUSTOM });
    renderNew();
    await waitFor(() => expect(spaceValue()).toBe(CUSTOM));
  });

  it('target_category_id 不属于岗位空间时不选分类', async () => {
    search = new URLSearchParams({ target_category_id: OTHER_CAT, job_card_id: uid('0000000000c1') });
    renderNew();
    await waitFor(() => expect(spaceValue()).toBe(ROLE));
    expect(categoryValue()).toBe('');
  });

  it('target_category_id 属于岗位空间时照常预填', async () => {
    search = new URLSearchParams({
      target_category_id: ROLE_CAT,
      job_card_id: uid('0000000000c1'),
      checklist_item_id: uid('0000000000d1'),
    });
    renderNew();
    await waitFor(() => {
      expect(spaceValue()).toBe(ROLE);
      expect(categoryValue()).toBe(ROLE_CAT);
    });
  });

  it('去记录不带空间时保存进用户的岗位空间', async () => {
    const seen: { body: { space_id?: string; category_id?: string } | null } = { body: null };
    server.use(
      http.post('*/api/v1/entries', async ({ request }) => {
        seen.body = (await request.json()) as { space_id?: string; category_id?: string };
        return HttpResponse.json({ id: uid('0000000000e1'), ...seen.body }, { status: 201 });
      }),
    );
    renderNew();
    await waitFor(() => expect(spaceValue()).toBe(ROLE));
    fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: '补一条笔记' } });
    fireEvent.click(screen.getByTestId('direct-save'));
    await waitFor(() => expect(seen.body?.space_id).toBe(ROLE));
    expect(seen.body?.category_id).toBeUndefined();
  });
});
