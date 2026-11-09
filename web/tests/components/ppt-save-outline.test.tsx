// @vitest-environment jsdom
/**
 * T87-03：完成页「大纲存入知识库」直接 createEntry 一条。
 * 标题《书名》大纲，正文含每页标题和要点。连点只发一次。
 * 不调模型，不计 organize_daily。失败：ApiError 走 ctx=ppt，其它走 common.error。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PptPanel } from '@/components/ppt/PptPanel';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { err, MOCK_BASE } from '@/mocks/utils';
import { renderWithProviders } from './render-with-providers';

const BOOK = '边界札记';
const READING_SPACE = '22222222-2222-4222-8222-222222222222';
const ENTRIES = `${MOCK_BASE}/entries`;

beforeEach(() => {
  sessionStorage.clear();
  mockPpt.reset();
  server.use(...pptHandlers);
  if (!mockKnowledge.state.spaces.some((s) => s.type === 'reading' && s.is_system)) {
    mockKnowledge.state.spaces.push({
      id: READING_SPACE,
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      is_system: true,
      entry_count: 0,
      updated_at: new Date().toISOString(),
    });
  }
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  mockPpt.reset();
});

async function openDone() {
  const created = await createConversation({ type: 'reading', book_title: BOOK });
  renderWithProviders(
    <PptPanel conversationId={created.id ?? ''} bookTitle={BOOK} pollMs={30} />,
  );
  const root = await screen.findByTestId('ppt-panel');
  await waitFor(() => expect(root.getAttribute('data-project')).toBeTruthy());
  fireEvent.click(within(root).getByRole('button', { name: '第1章' }));
  fireEvent.click(within(root).getByRole('button', { name: '确认范围' }));
  fireEvent.click(within(root).getByRole('button', { name: '下一步：生成大纲' }));
  await within(root).findByRole('button', { name: '下一步：选模板' });
  fireEvent.click(within(root).getByRole('button', { name: '下一步：选模板' }));
  await within(root).findByRole('radio', { name: '糖果紫' });
  fireEvent.click(within(root).getByRole('button', { name: '4 生成' }));
  await waitFor(() => expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('4'));
  mockPpt.e2e = 'complete';
  fireEvent.click(within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '生成' }));
  await screen.findByRole('region', { name: 'PPT 已生成' });
  return screen.getByTestId('ppt-panel');
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: '大纲存入知识库' }) as HTMLButtonElement;
}

describe('PPT 大纲存入知识库', () => {
  it('点一次 createEntry 一条，正文含每页标题，toast 是 reading.kb_saved，不计整理', async () => {
    const used = mockKnowledge.state.organizeUsed;
    const before = mockKnowledge.state.entries.length;
    await openDone();
    fireEvent.click(saveButton());
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('reading.kb_saved');
    expect(toast.textContent).toBe(t('reading.kb_saved', { 书名: BOOK, n: 1 }));
    const made = mockKnowledge.state.entries.filter((e) => e.title === `《${BOOK}》大纲`);
    expect(made).toHaveLength(1);
    const entry = made[0]!;
    expect(entry.space_id).toBe(READING_SPACE);
    const cat = mockKnowledge.state.categories.find((c) => c.id === entry.category_id);
    expect(cat?.name).toBe(BOOK);
    expect(cat?.space_id).toBe(READING_SPACE);
    expect(entry.source_type).toBe('reading');
    expect(entry.status).toBe('active');
    for (let i = 1; i <= 12; i++) {
      expect(entry.content_md).toContain(`第${i}页\n- 要点一\n- 要点二`);
    }
    expect(mockKnowledge.state.entries).toHaveLength(before + 1);
    expect(mockKnowledge.state.organizeUsed).toBe(used);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it('连点两次只发一次 createEntry，进行中按钮禁用', async () => {
    let posts = 0;
    server.use(
      http.post(ENTRIES, async () => {
        posts += 1;
        await delay('infinite');
        return HttpResponse.json({});
      }),
    );
    const before = mockKnowledge.state.entries.length;
    await openDone();
    const button = saveButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    expect(saveButton().getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(posts).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(posts).toBe(1);
    expect(mockKnowledge.state.entries).toHaveLength(before);
    expect(mockKnowledge.state.organizeUsed).toBe(0);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('失败时显示错误：非 ApiError 是 common.error，502 按 ctx=ppt 是 ppt.failed', async () => {
    const cases = [
      {
        name: 'TypeError',
        response: () => HttpResponse.error(),
        key: 'common.error' as const,
      },
      {
        name: '502',
        response: () => err(502, 'AI_UPSTREAM_ERROR'),
        key: 'ppt.failed' as const,
      },
    ];
    for (const item of cases) {
      cleanup();
      sessionStorage.clear();
      mockPpt.reset();
      mockKnowledge.reset();
      server.resetHandlers();
      server.use(...pptHandlers);
      mockKnowledge.state.spaces.push({
        id: READING_SPACE,
        name: '读书',
        type: 'reading',
        role_key: null,
        description: null,
        icon: null,
        is_system: true,
        entry_count: 0,
        updated_at: new Date().toISOString(),
      });
      server.use(http.post(ENTRIES, () => item.response()));
      const before = mockKnowledge.state.entries.length;
      await openDone();
      fireEvent.click(saveButton());
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key'), item.name).toBe(item.key);
      expect(alert.textContent, item.name).toBe(t(item.key));
      expect(mockKnowledge.state.entries, item.name).toHaveLength(before);
      expect(screen.queryByRole('status'), item.name).toBeNull();
      await waitFor(() => expect(saveButton().disabled, item.name).toBe(false));
    }
  });
});
