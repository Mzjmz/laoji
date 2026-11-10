// @vitest-environment jsdom
/** T86-03b：关掉 /knowledge/new 后，未确认的整理结果从 GET /organize 回到抽屉。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import { knowledgeHandlers, mockKnowledge, type MockOrganizeTask } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/new',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const OPEN = '00000000-0000-4000-8000-0000000000e1';
const CONFIRMED = '00000000-0000-4000-8000-0000000000e2';
const FAILED = '00000000-0000-4000-8000-0000000000e3';

function task(
  partial: Pick<MockOrganizeTask, 'status' | 'confirmed' | 'createdAt'> & {
    text: string;
    title: string;
  },
): MockOrganizeTask {
  return {
    result: {
      task_id: OPEN,
      original_text: partial.text,
      items: [{ title: partial.title, content_md: '正文' }],
      duplicates: [],
    },
    status: partial.status,
    confirmed: partial.confirmed,
    type: 'organize',
    spaceId: PREP_SPACE_ID,
    categoryId: PREP_CATEGORY_ID,
    source: { text: partial.text },
    allowSplit: true,
    createdAt: partial.createdAt,
  };
}

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

function renderNew() {
  return renderWithProviders(
    <KnowledgeShell>
      <KnowledgeNewPage />
    </KnowledgeShell>,
  );
}

describe('T86-03b /knowledge/new 恢复未确认整理', () => {
  it('打开页面从接口把结果放进抽屉，刷新后还在，可以确认或丢弃', async () => {
    const tasks = mockKnowledge.state.tasks;
    tasks.set(
      CONFIRMED,
      task({
        text: '已确认不要出现',
        title: '已确认',
        status: 'succeeded',
        confirmed: true,
        createdAt: '2026-11-10T03:00:00.000Z',
      }),
    );
    tasks.set(
      FAILED,
      task({
        text: '失败不要出现',
        title: '失败',
        status: 'failed',
        confirmed: false,
        createdAt: '2026-11-10T02:00:00.000Z',
      }),
    );
    tasks.set(
      OPEN,
      task({
        text: '关页前的原文',
        title: '恢复出来的标题',
        status: 'succeeded',
        confirmed: false,
        createdAt: '2026-11-10T01:00:00.000Z',
      }),
    );

    renderNew();
    expect(await screen.findByRole('dialog', { name: '整理结果' })).toBeTruthy();
    expect(screen.getByTestId('original').textContent).toContain('关页前的原文');
    expect(screen.getByDisplayValue('恢复出来的标题')).toBeTruthy();
    expect(screen.getByTestId('confirm-organize').hasAttribute('disabled')).toBe(false);
    expect(screen.getByTestId('discard-organize').textContent).toBe('丢弃');
    expect(screen.queryByText('已确认不要出现')).toBeNull();
    expect(screen.queryByText('失败不要出现')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '录入' })).toBeNull();

    cleanup();
    renderNew();
    expect(await screen.findByTestId('original')).toBeTruthy();
    expect(screen.getByTestId('original').textContent).toContain('关页前的原文');

    fireEvent.click(screen.getByTestId('discard-organize'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '整理结果' })).toBeNull());
    expect(screen.getByRole('dialog', { name: '录入' })).toBeTruthy();
    expect(mockKnowledge.state.tasks.get(OPEN)?.confirmed).toBe(false);
  });
});
