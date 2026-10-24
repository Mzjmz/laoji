// @vitest-environment jsdom
/**
 * Q7-10 / AC-G-8：确认框打开时焦点在安全按钮（取消 / 继续编辑），Esc 关闭。
 * 一个确认框一条。不改页面。删除空间在 main 上没有确认框（AC-04-6）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { mockPrep } from '@/mocks/fe-a-prep';
import { request } from '@/lib/api/client';
import { isJobCardInFlight } from '@/lib/api/hooks';
import type { PrepCard } from '@/lib/prep/types';
import { renderWithProviders } from './render-with-providers';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn(), refresh: () => {} }),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';
import { PrepApp } from '@/components/prep/PrepApp';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const st = mockKnowledge.state;

function renderP04() {
  return renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
}

/** 安全按钮必须是当前焦点，Esc 之后该按钮卸掉（框已关）。 */
function safeThenEsc(dialog: HTMLElement, name: string) {
  const safe = within(dialog).queryByRole('button', { name });
  const focused = !!safe && document.activeElement === safe;
  fireEvent.keyDown(document, { key: 'Escape' });
  const closed = safe ? !safe.isConnected : !dialog.isConnected;
  expect({ found: !!safe, focused, closed }).toEqual({ found: true, focused: true, closed: true });
}

beforeEach(() => {
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  mockPrep.reset();
  localStorage.clear();
  sessionStorage.clear();
  push.mockReset();
});
afterEach(() => cleanup());

describe('AC-G-8 知识库确认框', () => {
  it.fails(
    'AC-G-8: delete-category confirm has no cancel button, focus is not on the safe button',
    async () => {
      renderP04();
      await screen.findAllByTestId('category-item');
      fireEvent.click(screen.getByLabelText('删除 OLAP（ClickHouse）'));
      const dialog = screen.getByRole('dialog');
      expect(dialog.textContent).toContain('确定删除分类「OLAP（ClickHouse）」');
      safeThenEsc(dialog, '取消');
      expect(st.categories.map((c) => c.name)).toContain('OLAP（ClickHouse）');
    },
  );

  it.fails(
    'AC-G-8: non-empty delete-category dialog does not focus the cancel button',
    async () => {
      renderP04();
      await screen.findAllByTestId('category-item');
      fireEvent.click(screen.getByLabelText('删除 数据建模'));
      await act(async () => {
        fireEvent.click(screen.getByTestId('delete-category-ask'));
      });
      const dialog = await screen.findByRole('dialog', { name: '删除分类「数据建模」' });
      safeThenEsc(dialog, '取消');
      expect(st.categories.map((c) => c.name)).toContain('数据建模');
    },
  );

  it.fails('AC-04-6: delete-space has no confirm on main', async () => {
    renderP04();
    await screen.findByText('数据开发');
    fireEvent.click(screen.getByRole('button', { name: '删除 数据开发' }));
    const dialog = screen.getByRole('dialog');
    safeThenEsc(dialog, '取消');
    expect(st.spaces.some((s) => s.name === '数据开发')).toBe(true);
  });

  it.fails('AC-G-8: S10 leave dialog focuses 离开, not the safe button 继续编辑', async () => {
    const entryId = st.entries[0]!.id!;
    renderWithProviders(<EntryEditor entryId={entryId} />);
    const title = await screen.findByTestId('title');
    fireEvent.change(title, { target: { value: '没保存的修改' } });
    fireEvent.click(screen.getByTestId('cancel'));
    const dialog = screen.getByRole('dialog', { name: '还有未保存的修改' });
    expect(
      within(dialog)
        .getByText(/离开后修改不会保存/)
        .getAttribute('data-cell'),
    ).toBe('S10');
    safeThenEsc(dialog, '继续编辑');
    expect(push).not.toHaveBeenCalled();
  });
});

describe('AC-G-8 面试准备确认框', () => {
  async function create(over: Record<string, unknown> = {}) {
    return request<PrepCard>('post', '/job-cards', {
      body: { title: '数据开发', jd_text: JD, ...over },
    });
  }
  function select(id: string) {
    sessionStorage.setItem('laoji.prep.card', id);
  }
  async function analyzeFail(id: string) {
    await request('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: id },
      headers: { 'x-mock-scenario': 'step2_fail' },
    });
    for (let i = 0; i < 12; i++) {
      const card = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
        params: { jobCardId: id },
      });
      if (!isJobCardInFlight(card)) return card;
    }
    throw new Error('card still in flight');
  }

  it('AC-G-8 删除岗位卡：打开时焦点在取消，Esc 关闭', async () => {
    const card = await create({ title: '甲' });
    select(card.id!);
    renderWithProviders(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId(`menu-${card.id}`));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dialog = screen.getByRole('dialog', { name: '删除「甲」岗位卡？' });
    safeThenEsc(dialog, '取消');
    expect(screen.getByText('甲')).toBeTruthy();
  });

  it.fails(
    'AC-G-8: delete-resume confirm does not open from 编辑; list card has no resume_file_id',
    async () => {
      const file = mockPrep.seedFile({
        filename: 'cv.txt',
        text: '熟悉 Hive SQL 与 Spark 离线开发。',
      });
      const card = await create({ title: '甲', resume_file_id: file.id });
      select(card.id!);
      renderWithProviders(<PrepApp pollMs={20} />);
      fireEvent.click(await screen.findByTestId(`menu-${card.id}`));
      fireEvent.click(screen.getByRole('button', { name: '编辑' }));
      fireEvent.click(await screen.findByRole('button', { name: '删除简历' }));
      const dialog = screen.getByRole('dialog', { name: '删除这份简历？' });
      safeThenEsc(dialog, '取消');
      expect(mockPrep.file(file.id!)?.resume_text_redacted).toBeTruthy();
    },
  );

  it('AC-G-8 重新生成：打开时焦点在取消，Esc 关闭', async () => {
    const card = await create({ title: '换轮' });
    await analyzeFail(card.id!);
    select(card.id!);
    renderWithProviders(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    const dialog = await screen.findByRole('dialog', { name: '重新生成这张卡？' });
    safeThenEsc(dialog, '取消');
    expect(screen.getByTestId('generate')).toBeTruthy();
  });
});
