// @vitest-environment jsdom
/**
 * AC-12-8：服务端 POST generate 返回 needs_confirm 时，面板停在待确认。
 * 显示附录 F ppt.stale，不轮询，额度不变。不改 PptPanel.tsx。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PptPanel } from '@/components/ppt/PptPanel';
import { createConversation } from '@/lib/chat/api';
import { makeQueryClient } from '@/lib/api/hooks';
import { COPY } from '@/lib/generated/error-map';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import * as ppt from '@/lib/ppt/api';

beforeEach(() => {
  mockPpt.reset();
  server.use(...pptHandlers);
});

afterEach(() => {
  cleanup();
  mockPpt.reset();
});

function panel() {
  return screen.getByTestId('ppt-panel');
}

async function openToGenerate() {
  const conv = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  renderPanel(client, conv.id ?? '');
  await waitFor(() => expect(panel().getAttribute('data-project')).toBeTruthy());
  fireEvent.click(within(panel()).getByRole('button', { name: '第1章' }));
  fireEvent.click(within(panel()).getByRole('button', { name: '确认范围' }));
  fireEvent.click(within(panel()).getByRole('button', { name: '下一步：生成大纲' }));
  await within(panel()).findByRole('button', { name: '下一步：选模板' });
  fireEvent.click(within(panel()).getByRole('button', { name: '下一步：选模板' }));
  await within(panel()).findByRole('radio', { name: '糖果紫' });
  fireEvent.click(within(panel()).getByRole('button', { name: '下一步：生成' }));
  await waitFor(() => expect(panel().getAttribute('data-step')).toBe('4'));
  return panel().getAttribute('data-project') ?? '';
}

function renderPanel(client: ReturnType<typeof makeQueryClient>, conversationId: string) {
  render(
    <QueryClientProvider client={client}>
      <PptPanel conversationId={conversationId} bookTitle="虚构书稿" pollMs={30} />
    </QueryClientProvider>,
  );
}

describe('ppt stale guard', () => {
  // DEFECT: PptPanel 收到 400 stale_flags/needs_confirm 后只把错误映成 common.error。
  // 第 2–4 步没有 S22，也不出现附录 F ppt.stale。GenerateStep 在请求回来前锁成「生成中」，
  // status 仍是 draft，进度条不收。轮询没有开始，ppt_daily 仍是 2/3，项目仍是 draft。不改 PptPanel.tsx。
  it.fails(
    'AC-12-8 服务端 needs_confirm 时面板停在待确认并显示 ppt.stale，不轮询且额度不变',
    async () => {
      const id = await openToGenerate();
      const before = await ppt.getProject(id);
      const edited = await ppt.saveOutline(id, {
        scope: { ...before.scope, audience: '读书笔记' },
      });
      expect(edited.stale_flags).toEqual({ outline: true, template: true });
      expect(edited.status).toBe('draft');
      const quota = within(panel()).getByText('PPT 生成 今日剩余 2/3');
      const gets = () =>
        mockPpt.calls.filter((call) => call.method === 'GET' && call.path.endsWith(`/${id}`));
      const getsBefore = gets().length;

      fireEvent.click(within(panel()).getByRole('button', { name: '生成' }));
      await waitFor(() =>
        expect(
          mockPpt.calls.some((call) => call.method === 'POST' && call.path.endsWith('/generate')),
        ).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));

      const bar = screen.getByTestId('ppt-step-bar');
      for (const step of ['2', '3', '4']) {
        const item = bar.querySelector(`[data-step="${step}"]`);
        expect(item?.getAttribute('data-cell')).toBe('S22');
        expect(item?.getAttribute('data-copy-key')).toBe('ppt.stale');
      }
      const stale = within(panel())
        .getAllByRole('alert')
        .find((node) => node.getAttribute('data-copy-key') === 'ppt.stale');
      expect(stale?.textContent).toBe(COPY['ppt.stale']);
      expect(screen.queryByRole('progressbar', { name: '生成中' })).toBeNull();
      expect(within(panel()).getByTestId('ppt-generate-step').getAttribute('data-status')).toBe(
        'draft',
      );
      expect(quota.textContent).toBe('PPT 生成 今日剩余 2/3');
      expect(gets().length).toBe(getsBefore);
      expect(await ppt.getProject(id)).toMatchObject({
        status: 'draft',
        stale_flags: { outline: true, template: true },
      });
    },
  );
});
