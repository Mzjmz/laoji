// @vitest-environment jsdom
/** T86-03b：关掉 /knowledge/new 后，未确认的整理结果从 GET /organize 回到抽屉。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { elapsedParts } from '@/app/knowledge/_components/OrganizeActivity';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import { t } from '@/lib/i18n';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import { knowledgeHandlers, mockKnowledge, type MockOrganizeTask } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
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
    error?: string;
    items?: MockOrganizeTask['result']['items'];
  },
): MockOrganizeTask {
  return {
    result: {
      task_id: OPEN,
      original_text: partial.text,
      items: partial.items ?? [{ title: partial.title, content_md: '正文' }],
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
    ...(partial.error ? { error: partial.error } : {}),
  };
}

async function pasteAndOrganize(text: string) {
  renderNew();
  const area = (await screen.findByTestId('drawer-text')) as HTMLTextAreaElement;
  fireEvent.change(area, { target: { value: text } });
  await waitFor(() =>
    expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(screen.getByTestId('organize'));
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

describe('FX91-01 整理进行中和失败恢复', () => {
  it('elapsedParts 把等待折成分和秒，不足一分钟也是 0 分', () => {
    const start = '2026-10-28T02:00:00.000Z';
    const at = Date.parse(start);
    expect(elapsedParts(start, at + 130000)).toEqual({ m: 2, s: 10 });
    expect(elapsedParts(start, at)).toEqual({ m: 0, s: 0 });
    expect(elapsedParts(start, at - 5000)).toEqual({ m: 0, s: 0 });
    expect(elapsedParts('nope', at)).toEqual({ m: 0, s: 0 });
  });

  it('进行中恢复原文、已进行和停止，点击停止不会变成失败', async () => {
    mockKnowledge.state.tasks.set(
      OPEN,
      task({
        text: '还在整理的原文',
        title: '不会出现',
        status: 'running',
        confirmed: false,
        createdAt: new Date(Date.now() - 130000).toISOString(),
        items: [],
      }),
    );
    renderNew();
    const dialog = await screen.findByRole('dialog', { name: '录入' });
    await waitFor(() => {
      expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(
        '还在整理的原文',
      );
      expect((screen.getByTestId('drawer-space') as HTMLSelectElement).value).not.toBe('');
    });
    expect(document.querySelector('[data-copy-key="organize.running"]')).toBeTruthy();
    expect(document.querySelector('[data-copy-key="common.elapsed"]')?.textContent ?? '').toMatch(
      /已进行 \d+ 分 \d+ 秒/,
    );
    const stop = screen.getByTestId('organize-stop');
    expect(stop.getAttribute('data-copy-key')).toBe('common.stop');
    expect((stop as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.textContent ?? '').not.toContain('60 秒');
    expect(dialog.textContent ?? '').not.toContain('1 分钟');
    expect(screen.queryByTestId('organize-item')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '整理结果' })).toBeNull();
    fireEvent.click(stop);
    expect(screen.queryByTestId('organize-error')).toBeNull();
    expect(document.querySelector('[data-copy-key="organize.running"]')).toBeTruthy();
    expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(true);
  });

  it('build_failed 关掉再开仍是原文和一条失败，重试同一原文，放弃后不再出现，不扣次', async () => {
    const text = '桥接失败的原文 [mock:build_failed]';
    const before = mockKnowledge.state.entries.filter((row) => !row.deleted).length;
    await pasteAndOrganize(text);
    await waitFor(() =>
      expect(document.querySelectorAll('[data-copy-key="ai.failed"]')).toHaveLength(1),
    );
    expect(mockKnowledge.state.organizeUsed).toBe(0);
    expect(screen.getByTestId('organize-retry')).toBeTruthy();
    expect(screen.getByTestId('organize-abandon')).toBeTruthy();
    expect(document.querySelector('[data-copy-key="common.no_charge"]')).toBeTruthy();
    expect(screen.queryByTestId('organize-item')).toBeNull();
    expect(screen.getByRole('dialog', { name: '录入' }).textContent ?? '').not.toContain('60 秒');

    cleanup();
    renderNew();
    expect(await screen.findByRole('dialog', { name: '录入' })).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(text),
    );
    expect(document.querySelectorAll('[data-copy-key="ai.failed"]')).toHaveLength(1);
    expect(screen.queryByTestId('organize-item')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '整理结果' })).toBeNull();
    const retry = screen.getByTestId('organize-retry') as HTMLButtonElement;
    const abandon = screen.getByTestId('organize-abandon') as HTMLButtonElement;
    await waitFor(() => expect(retry.disabled).toBe(false));
    expect(abandon.disabled).toBe(false);
    expect(mockKnowledge.state.organizeUsed).toBe(0);

    const tasksBefore = mockKnowledge.state.tasks.size;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(mockKnowledge.state.tasks.size).toBe(tasksBefore + 1);
      expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(false);
    });
    expect(document.querySelectorAll('[data-copy-key="ai.failed"]')).toHaveLength(1);
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(text);
    expect(mockKnowledge.state.organizeUsed).toBe(0);
    expect(mockKnowledge.state.entries.filter((row) => !row.deleted)).toHaveLength(before);

    fireEvent.click(screen.getByTestId('organize-abandon'));
    await waitFor(() => expect(document.querySelector('[data-copy-key="ai.failed"]')).toBeNull());
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(text);
    expect(mockKnowledge.state.entries.filter((row) => !row.deleted)).toHaveLength(before);
    expect([...mockKnowledge.state.tasks.values()].every((row) => row.confirmed)).toBe(true);

    cleanup();
    renderNew();
    expect(await screen.findByRole('dialog', { name: '录入' })).toBeTruthy();
    expect(document.querySelector('[data-copy-key="ai.failed"]')).toBeNull();
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('dialog', { name: '整理结果' })).toBeNull();
  });

  it('放弃请求失败时弹出 common.error，按钮恢复，organize-abandon 和失败状态还在', async () => {
    const text = '放弃会失败的原文 [mock:build_failed]';
    await pasteAndOrganize(text);
    await waitFor(() =>
      expect(document.querySelectorAll('[data-copy-key="ai.failed"]')).toHaveLength(1),
    );
    const abandon = screen.getByTestId('organize-abandon') as HTMLButtonElement;
    await waitFor(() => expect(abandon.disabled).toBe(false));
    let posts = 0;
    server.use(
      http.post('*/api/v1/organize/:taskId/confirm', () => {
        posts += 1;
        return err(500, 'INTERNAL_ERROR');
      }),
    );
    fireEvent.click(abandon);
    await waitFor(() =>
      expect(document.querySelector('[role="status"][data-copy-key="common.error"]')).toBeTruthy(),
    );
    const toast = document.querySelector('[role="status"][data-copy-key="common.error"]');
    expect(toast?.textContent).toBe(t('common.error'));
    expect(posts).toBe(1);
    const again = screen.getByTestId('organize-abandon') as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect((screen.getByTestId('organize-retry') as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelectorAll('[data-copy-key="ai.failed"]')).toHaveLength(1);
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(text);
    const failed = [...mockKnowledge.state.tasks.values()].filter((row) => row.status === 'failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((row) => row.confirmed === false)).toBe(true);

    fireEvent.click(again);
    await waitFor(() => expect(posts).toBe(2));
    expect(screen.getByTestId('organize-abandon')).toBeTruthy();
    expect(document.querySelector('[data-copy-key="ai.failed"]')).toBeTruthy();
    expect(failed.every((row) => row.confirmed === false)).toBe(true);
  });
});
