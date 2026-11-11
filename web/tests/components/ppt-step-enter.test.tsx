// @vitest-environment jsdom
/**
 * Q27-05：进入 P13 的 scope / outline / template / generate 各上报一次 ppt_step_enter。
 * 同一步骤再次渲染不再上报。POST /events 的 props 只有 step。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { PptPanel } from '@/components/ppt/PptPanel';
import { createConversation } from '@/lib/chat/api';
import { makeQueryClient } from '@/lib/api/hooks';
import { _resetTrack, flush } from '@/lib/track';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { MOCK_BASE } from '@/mocks/utils';

let CONV = '';

type Tracked = { name?: string; props?: Record<string, unknown> };

const posted: Tracked[][] = [];

beforeEach(async () => {
  posted.length = 0;
  _resetTrack();
  mockPpt.reset();
  const conv = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  CONV = conv.id ?? '';
  server.use(
    ...pptHandlers,
    http.post(`${MOCK_BASE}/events`, async ({ request }) => {
      const body = (await request.json()) as { events?: Tracked[] };
      posted.push(body.events ?? []);
      return new HttpResponse(null, { status: 202 });
    }),
  );
});

afterEach(() => {
  cleanup();
  _resetTrack();
  mockPpt.reset();
});

function renderPanel() {
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={client}>
      <PptPanel conversationId={CONV} bookTitle="虚构书稿" />
    </QueryClientProvider>,
  );
}

function panel() {
  return screen.getByTestId('ppt-panel');
}

async function expectSteps(steps: string[]) {
  await flush();
  const seen = posted.flat();
  expect(seen.map((event) => event.name)).toEqual(steps.map(() => 'ppt_step_enter'));
  expect(seen.map((event) => event.props)).toEqual(steps.map((step) => ({ step })));
}

describe('ppt_step_enter', () => {
  it('按顺序走完四步正好 4 条，props 只有 step，同一步再渲染不另报', async () => {
    renderPanel();
    await waitFor(() => expect(panel().getAttribute('data-project')).toBeTruthy());
    expect(panel().getAttribute('data-step')).toBe('1');
    await within(panel()).findByRole('button', { name: '第1章' });

    fireEvent.click(within(panel()).getByRole('button', { name: '第1章' }));
    fireEvent.click(within(panel()).getByRole('radio', { name: '读书笔记' }));
    fireEvent.click(within(panel()).getByRole('button', { name: '确认范围' }));
    expect(panel().getAttribute('data-step')).toBe('1');
    await expectSteps(['scope']);

    fireEvent.click(within(panel()).getByRole('button', { name: '下一步：生成大纲' }));
    await within(panel()).findByRole('button', { name: '下一步：选模板' });
    expect(panel().getAttribute('data-step')).toBe('2');
    const title = within(panel()).getByRole('textbox', { name: '第1页标题' });
    fireEvent.change(title, { target: { value: '改过的标题' } });
    expect((title as HTMLInputElement).value).toBe('改过的标题');
    expect(panel().getAttribute('data-step')).toBe('2');
    await expectSteps(['scope', 'outline']);

    fireEvent.click(within(panel()).getByRole('button', { name: '下一步：选模板' }));
    await within(panel()).findByRole('radio', { name: '糖果紫' });
    expect(panel().getAttribute('data-step')).toBe('3');
    fireEvent.click(within(panel()).getByRole('radio', { name: '水墨雅致' }));
    expect(panel().getAttribute('data-step')).toBe('3');
    await expectSteps(['scope', 'outline', 'template']);

    fireEvent.click(within(panel()).getByRole('button', { name: '下一步：生成' }));
    await waitFor(() => expect(panel().getAttribute('data-step')).toBe('4'));
    await expectSteps(['scope', 'outline', 'template', 'generate']);

    fireEvent.click(within(panel()).getByRole('button', { name: '4 生成' }));
    await expectSteps(['scope', 'outline', 'template', 'generate']);
  });
});
