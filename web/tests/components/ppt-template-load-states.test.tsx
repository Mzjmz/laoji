// @vitest-environment jsdom
/** AC-12-11：GET /ppt/templates。失败用 common.load_failed，可重试，下一步禁用。加载中只默认选中糖果紫。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { PptPanel } from '@/components/ppt/PptPanel';
import { TemplateStep, type PptTemplateOption } from '@/components/ppt/TemplateStep';
import { createConversation } from '@/lib/chat/api';
import { makeQueryClient } from '@/lib/api/hooks';
import { COPY } from '@/lib/generated/error-map';
import { pptStepsState, type PptStepsState } from '@/lib/ppt/steps';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { err, MOCK_BASE } from '@/mocks/utils';

const TEMPLATES: PptTemplateOption[] = [
  { id: 'candy_purple', name: '糖果紫', thumbnail_url: '/tpl/candy.png' },
  { id: 'ink_wash', name: '水墨雅致', thumbnail_url: '/tpl/ink.png' },
  { id: 'clear_blue', name: '清爽蓝', thumbnail_url: '/tpl/clear.png' },
];
let CONV = '';

afterEach(() => {
  cleanup();
  mockPpt.reset();
});

function radio(name: string): HTMLInputElement {
  return screen.getByRole('radio', { name }) as HTMLInputElement;
}

async function renderPanel(patch: Partial<PptStepsState> = {}) {
  const conv = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  CONV = conv.id ?? '';
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  client.setQueryData(
    ['ppt', 'panel', CONV],
    pptStepsState({
      step: 'template',
      scopeConfirmed: true,
      scope: { book_title: '虚构书稿', audience: '团队分享', pages: 12, focus_chapters: [] },
      outline: [{ title: '第1页', points: ['要点一', '要点二'] }],
      templateId: null,
      ...patch,
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <PptPanel conversationId={CONV} bookTitle="虚构书稿" />
    </QueryClientProvider>,
  );
}

describe('TemplateStep load states', () => {
  it('AC-12-11 模板列表失败显示 common.load_failed 并可重试，下一步禁用', () => {
    const onRetry = vi.fn();
    const onNext = vi.fn();
    render(
      <TemplateStep
        templates={TEMPLATES}
        value="ink_wash"
        loadState="failed"
        onSelect={() => {}}
        onRetry={onRetry}
        onNext={onNext}
      />,
    );
    const failed = screen.getByTestId('ppt-templates-failed');
    expect(failed.querySelector('[data-copy-key="common.load_failed"]')?.textContent).toBe(
      COPY['common.load_failed'],
    );
    expect(document.querySelector('[data-pose]')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    const next = screen.getByRole('button', { name: '下一步：生成' }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(onNext).not.toHaveBeenCalled();
  });

  it('AC-12-11 加载中除糖果紫外没有模板被默认选中', () => {
    for (const value of ['ink_wash', 'clear_blue'] as const) {
      cleanup();
      const onSelect = vi.fn();
      const onNext = vi.fn();
      render(
        <TemplateStep
          templates={TEMPLATES}
          value={value}
          loadState="loading"
          onSelect={onSelect}
          onNext={onNext}
        />,
      );
      const loading = screen.getByTestId('ppt-template-loading');
      expect(loading.querySelector('[data-copy-key="common.loading"]')?.textContent).toBe(
        COPY['common.loading'],
      );
      expect(loading.querySelector('[data-pose="think"]')).toBeTruthy();
      expect(radio('糖果紫').checked).toBe(true);
      expect(radio('水墨雅致').checked).toBe(false);
      expect(radio('清爽蓝').checked).toBe(false);
      fireEvent.click(radio(value === 'ink_wash' ? '水墨雅致' : '清爽蓝'));
      expect(onSelect).not.toHaveBeenCalled();
      const next = screen.getByRole('button', { name: '下一步：生成' }) as HTMLButtonElement;
      expect(next.disabled).toBe(true);
      fireEvent.click(next);
      expect(onNext).not.toHaveBeenCalled();
    }
  });

  it('AC-12-11 列表尚未返回时不把已记住的水墨显示为选中', async () => {
    server.use(...pptHandlers);
    server.use(
      http.get(`${MOCK_BASE}/ppt/templates`, async () => {
        await delay('infinite');
        return HttpResponse.json(TEMPLATES);
      }),
    );
    await renderPanel({ templateSelected: true, templateId: 'ink_wash' });
    expect(await screen.findByText(COPY['common.loading'])).toBeTruthy();
    expect(screen.queryByRole('radio', { name: '水墨雅致' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '清爽蓝' })).toBeNull();
    const next = screen.getByRole('button', { name: '下一步：生成' }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    fireEvent.click(screen.getByRole('button', { name: '4 生成' }));
    expect(mockPpt.calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('AC-12-11 GET /ppt/templates 失败后重试成功，仍默认糖果紫', async () => {
    let fail = true;
    let gets = 0;
    server.use(...pptHandlers);
    server.use(
      http.get(`${MOCK_BASE}/ppt/templates`, () => {
        gets += 1;
        if (fail) return err(500, 'INTERNAL_ERROR');
        return HttpResponse.json(TEMPLATES);
      }),
    );
    await renderPanel();
    const failed = await screen.findByTestId('ppt-templates-failed');
    expect(failed.querySelector('[data-copy-key="common.load_failed"]')?.textContent).toBe(
      COPY['common.load_failed'],
    );
    const before = gets;
    const stepNext = screen.getByRole('button', { name: '4 生成' }) as HTMLButtonElement;
    expect(stepNext.disabled).toBe(true);
    fireEvent.click(stepNext);
    expect(mockPpt.calls.some((call) => call.method === 'PATCH')).toBe(false);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('radio', { name: '糖果紫' });
    await waitFor(() => expect(gets).toBe(before + 1));
    expect(radio('糖果紫').checked).toBe(true);
    expect(radio('水墨雅致').checked).toBe(false);
    expect(radio('清爽蓝').checked).toBe(false);
    expect((screen.getByTestId('template-next') as HTMLButtonElement).disabled).toBe(false);
  });
});
