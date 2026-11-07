// @vitest-environment jsdom
/**
 * T54-08 / T67-08 AC-09-8：备战清单「去补笔记」走 checklistEntryHref，进入 /knowledge/new。
 * 匹配区渲染 checklist，点击后按这条 href 打开知识库 new 页（KnowledgeShell 同壳）。
 * 录入抽屉必须可见，空间和分类下拉与 query 的 space_id、category_id 一致。
 * T54-01 已合入：抽屉打开后，「其他空间」「大数据开发」同时出现在栏 2 和 option 上。
 * 栏 2 用 within(space-nav) 取这两段回显，不断言全页唯一。抽屉值和选项断言不放宽。
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchView } from '@/components/prep/MatchView';
import { server } from '@/mocks/node';
import { checklistEntryHref, PREP_SPACE_ID } from '@/lib/prep/links';
import type { PrepCard, PrepChecklistItem } from '@/lib/prep/types';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge/new',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import KnowledgeLayout from '@/app/knowledge/layout';
import KnowledgeNewPage from '@/app/knowledge/new/page';

const CARD_ID = '00000000-0000-4000-8000-0000000000c8';
const ITEM_ID = '00000000-0000-4000-8000-0000000000c7';
/** 不是 PREP_CATEGORY_ID，用来确认抽屉读的是 query，不是写死的系统分类。 */
const TARGET_CATEGORY = '00000000-0000-4000-8000-0000000000c9';
/** 排在列表第一项。只取当前选择或第一项时，对不上 query。 */
const DECOY_SPACE = '00000000-0000-4000-8000-0000000000d1';
const DECOY_CATEGORY = '00000000-0000-4000-8000-0000000000d2';

const ITEM: PrepChecklistItem = {
  id: ITEM_ID,
  text: '补一条 Hive 分区笔记',
  done: false,
  target_category_id: TARGET_CATEGORY,
};

function card(): PrepCard {
  return {
    id: CARD_ID,
    phase: 'done',
    analyze_status: 'ready',
    has_resume: true,
    match_basis: 'resume',
    match_score: 70,
    confidence: 'normal',
    j14_free_pending: false,
    match: {
      score: 70,
      confidence: 'normal',
      basis: 'resume',
      strengths: ['Hive'],
      improvements: [],
      skills: [],
    },
    plan: { checklist: [ITEM] },
  };
}

function categoriesFor(spaceId: string) {
  const decoy = {
    id: DECOY_CATEGORY,
    space_id: spaceId,
    parent_id: null,
    name: '其他分类',
    sort: 0,
    entry_count: 0,
  };
  if (spaceId !== PREP_SPACE_ID) return [decoy];
  return [
    decoy,
    {
      id: TARGET_CATEGORY,
      space_id: PREP_SPACE_ID,
      parent_id: null,
      name: 'Hive',
      sort: 1,
      entry_count: 0,
    },
  ];
}

beforeEach(() => {
  search = new URLSearchParams();
  server.use(
    http.get('*/api/v1/spaces', () =>
      HttpResponse.json([
        {
          id: DECOY_SPACE,
          name: '其他空间',
          type: 'custom',
          is_system: false,
          entry_count: 0,
        },
        {
          id: PREP_SPACE_ID,
          name: '大数据开发',
          type: 'role',
          is_system: false,
          entry_count: 0,
        },
      ]),
    ),
    http.get('*/api/v1/spaces/:spaceId/categories', ({ params }) =>
      HttpResponse.json(categoriesFor(String(params.spaceId))),
    ),
    http.get('*/api/v1/me', () =>
      HttpResponse.json({
        id: '00000000-0000-4000-8000-0000000000a2',
        email: 'old@example.com',
        nickname: '老己',
        onboarded: true,
      }),
    ),
  );
});

afterEach(() => cleanup());

describe('AC-09-8 去补笔记', () => {
  it('AC-09-8 去补笔记进入 new 页打开抽屉，空间和分类与 query 一致', async () => {
    renderWithProviders(<MatchView card={card()} onUpload={() => {}} onToggle={async () => {}} />);
    const link = await screen.findByTestId(`to-note-${ITEM_ID}`);
    const href = link.getAttribute('href') ?? '';
    expect(href).toBe(checklistEntryHref(CARD_ID, ITEM));
    expect(link.textContent).toBe('去补笔记');
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);

    const q = href.split('?')[1] ?? '';
    search = new URLSearchParams(q);
    expect(search.get('space_id')).toBe(PREP_SPACE_ID);
    expect(search.get('category_id')).toBe(TARGET_CATEGORY);
    expect(search.get('job_card_id')).toBe(CARD_ID);
    expect(search.get('checklist_item_id')).toBe(ITEM_ID);

    cleanup();
    renderWithProviders(
      <KnowledgeLayout>
        <KnowledgeNewPage />
      </KnowledgeLayout>,
    );
    const nav = await screen.findByTestId('space-nav');
    expect(await within(nav).findByText(/其他空间/)).toBeTruthy();
    expect(within(nav).getByText(/大数据开发/)).toBeTruthy();

    const drawer = await screen.findByRole('dialog', { name: '录入' });
    expect(drawer.querySelector('[data-page="P06-drawer"]')).toBeTruthy();
    await waitFor(() => {
      const space = screen.getByTestId('drawer-space') as HTMLSelectElement;
      const category = screen.getByTestId('drawer-category') as HTMLSelectElement;
      expect(space.value).toBe(search.get('space_id'));
      expect(category.value).toBe(search.get('category_id'));
      expect(space.querySelector(`option[value="${search.get('space_id')}"]`)).toBeTruthy();
      expect(category.querySelector(`option[value="${search.get('category_id')}"]`)).toBeTruthy();
    });
  });
});
