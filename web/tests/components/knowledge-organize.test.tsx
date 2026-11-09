// @vitest-environment jsdom
/** Q7-04：OrganizeCompare 与 useOrganize。网络走 MSW，不调真实模型。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { knowledgeHandlers, mockKnowledge, ORGANIZE_DAILY } from '@/mocks/fe-b-knowledge';
import { useQuota } from '@/lib/api/hooks';
import { COPY } from '@/lib/generated/error-map';
import type { EntryInput } from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

/** 下一次 POST /organize 直接 504。用来测对比页「重新整理」，不靠正文里的超时标记。 */
let failOrganize = false;
/** 第二次整理（重新整理）挂起，直到测试放行。 */
let reorganizeHold: Promise<void> | null = null;
let releaseReorganizeHold: (() => void) | null = null;
const entryPosts: EntryInput[] = [];
const organizePosts: { source?: { text?: string } }[] = [];
const confirmPosts: { items: EntryInput[] }[] = [];

const watchPosts = () => [
  http.post('*/api/v1/entries', async ({ request }) => {
    entryPosts.push((await request.clone().json()) as EntryInput);
    return undefined;
  }),
  http.post('*/api/v1/organize', async ({ request }) => {
    organizePosts.push((await request.clone().json()) as { source?: { text?: string } });
    if (failOrganize) return err(504, 'AI_TIMEOUT');
    if (reorganizeHold && organizePosts.length > 1) await reorganizeHold;
    return undefined;
  }),
  http.post('*/api/v1/organize/:taskId/confirm', async ({ request }) => {
    confirmPosts.push((await request.clone().json()) as { items: EntryInput[] });
    return undefined;
  }),
];

/** 剩余次数跟 mock 的 organizeUsed 走，失败重试触发的 refresh 不会自己把次数改掉。 */
const quotaLive = () =>
  http.get('*/api/v1/quota', () => {
    const used = mockKnowledge.state.organizeUsed;
    return HttpResponse.json({
      date: '2026-10-24',
      items: [
        {
          key: 'organize_daily',
          used,
          reserved: 0,
          limit: ORGANIZE_DAILY,
          remaining: ORGANIZE_DAILY - used,
          warn80: false,
        },
      ],
    });
  });

function QuotaProbe() {
  const it = useQuota().item('organize_daily');
  return <span data-testid="quota-probe">{it ? `${it.remaining}/${it.limit}` : ''}</span>;
}

const renderPage = () =>
  renderWithProviders(
    <>
      <QuotaProbe />
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>
    </>,
  );

const st = mockKnowledge.state;
const alive = () => st.entries.filter((e) => !e.deleted);
const spaceId = () => st.spaces[0]!.id!;

beforeEach(() => {
  failOrganize = false;
  reorganizeHold = null;
  releaseReorganizeHold = null;
  entryPosts.length = 0;
  organizePosts.length = 0;
  confirmPosts.length = 0;
  search = new URLSearchParams();
  mockKnowledge.reset();
  server.use(...watchPosts(), ...knowledgeHandlers, quotaLive());
});
afterEach(() => {
  releaseReorganizeHold?.();
  reorganizeHold = null;
  releaseReorganizeHold = null;
  cleanup();
});

const paste = (text: string) =>
  fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: text } });
const clickAct = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};
const openDrawer = async () => {
  renderPage();
  fireEvent.click(await screen.findByTestId('open-drawer'));
  await screen.findByTestId('drawer-text');
};
/** 粘贴后提交整理，停在对比页，尚未点确认。 */
const organizeToCompare = async (text: string) => {
  await openDrawer();
  paste(text);
  await clickAct('organize');
  await screen.findByTestId('organize-items');
};

describe('Q7-04 OrganizeCompare', () => {
  it('AC-06-1 未点确认前不入库，没有 POST /entries', async () => {
    const before = alive().length;
    await organizeToCompare('虚构对比甲\n说明\n\n虚构对比乙');
    expect(screen.getByTestId('original').textContent).toContain('虚构对比甲');
    expect(screen.getAllByTestId('organize-item')).toHaveLength(2);
    expect(entryPosts).toEqual([]);
    expect(confirmPosts).toEqual([]);
    expect(alive()).toHaveLength(before);
    expect(screen.queryByText('已入库')).toBeNull();
  });

  it('AC-06-2 拆成 3 条只勾 2 条，确认请求体恰好是这 2 条，额度只计 1 次', async () => {
    const categoryId = st.categories[0]!.id!;
    search = new URLSearchParams({ cat: categoryId });
    await openDrawer();
    await waitFor(() =>
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(categoryId),
    );
    paste('甲\n\n乙\n\n丙');
    await clickAct('organize');
    await screen.findByTestId('organize-items');
    const items = screen.getAllByTestId('organize-item');
    expect(items).toHaveLength(3);
    fireEvent.click(within(items[1]!).getByRole('checkbox'));
    expect(screen.getByTestId('picked').textContent).toBe('已选 2/3');
    await clickAct('confirm-organize');
    await waitFor(() => expect(alive()).toHaveLength(3));

    expect(confirmPosts).toHaveLength(1);
    expect(confirmPosts[0]!.items).toEqual([
      {
        title: '甲',
        content_md: '甲',
        key_points: ['甲'],
        tags: [],
        difficulty: null,
        source_type: 'paste',
        space_id: spaceId(),
        category_id: categoryId,
      },
      {
        title: '丙',
        content_md: '丙',
        key_points: ['丙'],
        tags: [],
        difficulty: null,
        source_type: 'paste',
        space_id: spaceId(),
        category_id: categoryId,
      },
    ]);
    expect(entryPosts).toEqual([]);
    expect(organizePosts).toHaveLength(1);
    expect(st.organizeUsed).toBe(1);
    expect(screen.getByTestId('quota-probe').textContent).toBe(`29/${ORGANIZE_DAILY}`);
    expect(
      alive()
        .slice(1)
        .map((e) => e.title),
    ).toEqual(['甲', '丙']);
  });

  it('AC-06-3 重新整理超时：文案 organize.timeout，原文保留，可重试，额度不变', async () => {
    const source = '虚构原文保留，未发给模型';
    await organizeToCompare(source);
    expect(st.organizeUsed).toBe(1);
    expect(screen.getByTestId('quota-probe').textContent).toBe(`29/${ORGANIZE_DAILY}`);

    failOrganize = true;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新整理' }));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.timeout"]')).not.toBeNull(),
    );
    expect(screen.getByTestId('original').textContent).toBe(source);
    expect(screen.getAllByTestId('organize-item')).toHaveLength(1);
    const retry = screen.getByRole('button', { name: '重新整理' });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    expect(st.organizeUsed).toBe(1);
    expect(screen.getByTestId('quota-probe').textContent).toBe(`29/${ORGANIZE_DAILY}`);
    expect(entryPosts).toEqual([]);
  });

  it('AC-06-4 次数用完整理按钮置灰（S36），直接保存仍可用并入库', async () => {
    st.organizeUsed = ORGANIZE_DAILY;
    await openDrawer();
    paste('虚构直接保存\n正文留在抽屉里');
    await waitFor(() => {
      expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('organize').dataset.cell).toBe('S36');
      expect((screen.getByTestId('direct-save') as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.getByTestId('quota-probe').textContent).toBe(`0/${ORGANIZE_DAILY}`);

    const before = alive().length;
    await clickAct('direct-save');
    await waitFor(() => expect(alive()).toHaveLength(before + 1));
    expect(entryPosts).toEqual([
      {
        space_id: spaceId(),
        title: '虚构直接保存',
        content_md: '虚构直接保存\n正文留在抽屉里',
        source_type: 'paste',
        status: 'active',
      },
    ]);
    expect(alive().at(-1)).toMatchObject({ title: '虚构直接保存', status: 'active' });
    expect(await screen.findByText('已保存')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(organizePosts).toEqual([]);
    expect(confirmPosts).toEqual([]);
    expect(st.organizeUsed).toBe(ORGANIZE_DAILY);
    expect(screen.getByTestId('quota-probe').textContent).toBe(`0/${ORGANIZE_DAILY}`);
  });

  it('重新整理进行中按钮换成 organize.running，放行后回到「重新整理」', async () => {
    reorganizeHold = new Promise((resolve) => {
      releaseReorganizeHold = resolve;
    });
    await organizeToCompare('虚构进行中原文');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新整理' }));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.running"]')?.textContent).toBe(
        COPY['organize.running'],
      ),
    );
    const running = screen.getByRole('button', {
      name: COPY['organize.running'],
    }) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    expect(running.getAttribute('aria-busy')).toBe('true');
    const release = releaseReorganizeHold;
    reorganizeHold = null;
    releaseReorganizeHold = null;
    release?.();
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '重新整理' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(document.querySelector('[data-copy-key="organize.running"]')).toBeNull();
  });
});
