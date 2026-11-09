// @vitest-environment jsdom
/** Q13-02 P05：对当前条目整理。网络走 MSW，不调真实模型。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { knowledgeHandlers, mockKnowledge, ORGANIZE_DAILY } from '@/mocks/fe-b-knowledge';
import { COPY } from '@/lib/generated/error-map';
import type { EntryInput } from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';

type OrgBody = { source?: { entry_id?: string }; allow_split?: boolean };
type FailMode = 'ok' | 'timeout' | 'upstream';

let failMode: FailMode = 'ok';
/** 挂起 runOrganize 背后的 POST /organize，直到测试放行。 */
let organizeHold: Promise<void> | null = null;
let releaseOrganizeHold: (() => void) | null = null;
const organizePosts: OrgBody[] = [];
const confirmPosts: { items?: EntryInput[] }[] = [];
const entryPosts: EntryInput[] = [];

const watchPosts = () => [
  http.post('*/api/v1/entries', async ({ request }) => {
    entryPosts.push((await request.clone().json()) as EntryInput);
    return undefined;
  }),
  http.post('*/api/v1/organize', async ({ request }) => {
    organizePosts.push((await request.clone().json()) as OrgBody);
    if (failMode === 'timeout') return err(504, 'AI_TIMEOUT');
    if (failMode === 'upstream') return err(502, 'AI_UPSTREAM_ERROR');
    if (organizeHold) await organizeHold;
    return undefined;
  }),
  http.post('*/api/v1/organize/:taskId/confirm', async ({ request }) => {
    confirmPosts.push((await request.clone().json()) as { items?: EntryInput[] });
    return undefined;
  }),
];

const quotaEmpty = () =>
  http.get('*/api/v1/quota', () =>
    HttpResponse.json({
      date: '2026-10-24',
      items: [
        {
          key: 'organize_daily',
          used: ORGANIZE_DAILY,
          reserved: 0,
          limit: ORGANIZE_DAILY,
          remaining: 0,
          warn80: false,
        },
      ],
    }),
  );

const st = mockKnowledge.state;
const alive = () => st.entries.filter((e) => !e.deleted);
let entryId = '';
const row = () => st.entries.find((e) => e.id === entryId)!;

beforeEach(() => {
  failMode = 'ok';
  organizeHold = null;
  releaseOrganizeHold = null;
  organizePosts.length = 0;
  confirmPosts.length = 0;
  entryPosts.length = 0;
  mockKnowledge.reset();
  entryId = st.entries[0]!.id!;
  server.use(...watchPosts(), ...knowledgeHandlers);
});
afterEach(() => {
  releaseOrganizeHold?.();
  organizeHold = null;
  releaseOrganizeHold = null;
  cleanup();
});

const detailText = () => screen.getByTestId('detail-content').textContent;
const organizeBtn = () => screen.getByTestId('organize-entry') as HTMLButtonElement;

const renderDetail = async () => {
  renderWithProviders(<EntryDetail entryId={entryId} />);
  await screen.findByTestId('detail-content');
  await screen.findByTestId('organize-entry');
};

const clickOrganize = async () => {
  await act(async () => {
    fireEvent.click(organizeBtn());
  });
};

/** 整理成功并停在对比对话框，尚未点确认。 */
const organizeToCompare = async () => {
  await renderDetail();
  await waitFor(() => expect(organizeBtn().disabled).toBe(false));
  const before = detailText();
  await clickOrganize();
  await screen.findByTestId('organize-items');
  expect(screen.getByRole('dialog', { name: 'AI 整理此条目' })).toBeTruthy();
  return before;
};

describe('Q13-02 详情整理', () => {
  it('AC-06-1 详情整理请求带 entry_id，出现对比且确认前不入库', async () => {
    const beforeCount = alive().length;
    const version = row().version;
    const raw = row().content_md;
    const before = await organizeToCompare();

    expect(organizePosts).toEqual([{ allow_split: true, source: { entry_id: entryId } }]);
    expect(screen.getByTestId('original').textContent).toBe(raw);
    expect(confirmPosts).toEqual([]);
    expect(entryPosts).toEqual([]);
    expect(alive()).toHaveLength(beforeCount);
    expect(detailText()).toBe(before);
    expect(row().version).toBe(version);
    expect(document.querySelector('[data-quota="organize_daily"]')).not.toBeNull();

    fireEvent.click(screen.getByTestId('dialog-overlay'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(confirmPosts).toEqual([]);
    expect(entryPosts).toEqual([]);
    expect(detailText()).toBe(before);
    expect(alive()).toHaveLength(beforeCount);
  });

  it('AC-06-1 用户确认后才调用 confirm，确认前请求体尚未发出', async () => {
    const raw = row().content_md;
    await organizeToCompare();
    expect(confirmPosts).toEqual([]);
    expect(entryPosts).toEqual([]);

    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-organize'));
    });
    await waitFor(() => expect(confirmPosts).toHaveLength(1));
    expect(confirmPosts[0]!.items?.length).toBeGreaterThan(0);
    expect(entryPosts).toEqual([]);
    expect(row().content_md).toBe(raw);
    expect(alive().length).toBeGreaterThan(1);
  });

  it('AC-06-3 详情整理超时：文案 organize.timeout，原文保留，可重试，额度不变', async () => {
    failMode = 'timeout';
    await renderDetail();
    await waitFor(() =>
      expect(document.querySelector('[data-quota="organize_daily"]')?.textContent).toContain(
        '26/30',
      ),
    );
    const before = detailText();
    const raw = row().content_md;
    const version = row().version;
    await clickOrganize();
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.timeout"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-copy-key="organize.timeout"]')?.textContent).toBe(
      COPY['organize.timeout'],
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('organize-items')).toBeNull();
    expect(detailText()).toBe(before);
    expect(row().content_md).toBe(raw);
    expect(row().version).toBe(version);
    expect(st.organizeUsed).toBe(0);
    expect(confirmPosts).toEqual([]);
    expect(entryPosts).toEqual([]);
    expect(document.querySelector('[data-quota="organize_daily"]')?.textContent).toContain('26/30');
    expect(organizeBtn().disabled).toBe(false);

    failMode = 'ok';
    await clickOrganize();
    await screen.findByTestId('organize-items');
    expect(organizePosts).toHaveLength(2);
    expect(organizePosts.every((b) => b.source?.entry_id === entryId)).toBe(true);
    expect(confirmPosts).toEqual([]);
    expect(detailText()).toBe(before);
    expect(st.organizeUsed).toBe(1);
  });

  it('AC-06-4 organize_daily 用尽：详情「AI 整理此条目」置灰（S36）', async () => {
    server.use(quotaEmpty());
    await renderDetail();
    await waitFor(() => {
      expect(organizeBtn().disabled).toBe(true);
      expect(organizeBtn().dataset.cell).toBe('S36');
    });
    expect(document.querySelector('[data-quota="organize_daily"]')?.textContent).toContain('0/30');
    const before = detailText();
    fireEvent.click(organizeBtn());
    expect(organizePosts).toEqual([]);
    expect(confirmPosts).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(detailText()).toBe(before);
    expect(st.organizeUsed).toBe(0);
  });

  it('上游 AI_UPSTREAM_ERROR 显示 ai.failed，详情原文保留，未确认不入库', async () => {
    failMode = 'upstream';
    await renderDetail();
    await waitFor(() => expect(organizeBtn().disabled).toBe(false));
    const before = detailText();
    const raw = row().content_md;
    await clickOrganize();
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="ai.failed"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-copy-key="ai.failed"]')?.textContent).toBe(
      COPY['ai.failed'],
    );
    expect(document.querySelector('[data-copy-key="organize.timeout"]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(detailText()).toBe(before);
    expect(row().content_md).toBe(raw);
    expect(confirmPosts).toEqual([]);
    expect(entryPosts).toEqual([]);
    expect(st.organizeUsed).toBe(0);
    expect(organizeBtn().disabled).toBe(false);
  });

  it('进行中挂起 runOrganize：出现 organize.running，按钮禁用且 aria-busy，完成后提示消失并打开对比', async () => {
    organizeHold = new Promise((resolve) => {
      releaseOrganizeHold = resolve;
    });
    await renderDetail();
    await waitFor(() => expect(organizeBtn().disabled).toBe(false));
    await clickOrganize();
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.running"]')).not.toBeNull(),
    );
    const hint = document.querySelector('[data-copy-key="organize.running"]');
    expect(hint?.textContent).toBe(COPY['organize.running']);
    expect(hint?.closest('[aria-live="polite"]')).not.toBeNull();
    expect(organizeBtn().disabled).toBe(true);
    expect(organizeBtn().getAttribute('aria-busy')).toBe('true');
    expect(organizeBtn().textContent).toBe('AI 整理此条目');
    expect(
      [...document.querySelectorAll('[data-loading-dots] [data-bead]')].map((node) =>
        node.getAttribute('data-bead'),
      ),
    ).toEqual(['blue', 'pink', 'orange']);
    expect(screen.queryByRole('dialog')).toBeNull();

    const release = releaseOrganizeHold;
    organizeHold = null;
    releaseOrganizeHold = null;
    release?.();
    await screen.findByRole('dialog', { name: 'AI 整理此条目' });
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.running"]')).toBeNull(),
    );
    expect(screen.getByTestId('organize-items')).toBeTruthy();
    expect(organizeBtn().disabled).toBe(false);
    expect(organizeBtn().getAttribute('aria-busy')).toBeNull();
  });
});
