// @vitest-environment jsdom
/**
 * AC-12-1 制作 PPT 打开四步面板，停在第 1 步。
 * AC-12-3 范围 → 大纲 → 模板 → 生成；回到第 1 步数据还在。
 * AC-12-7 今日 ppt_daily 剩余 0 时生成按钮置灰。
 * AC-12-8 生成后改范围，第 2–4 步 S22 / ppt.stale。
 * AC-12-11 未选模板时提交 candy_purple。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { MOCK_BASE } from '@/mocks/utils';
import { nav } from '../chat-nav';
import { setViewport } from '../narrow';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  mockPpt.reset();
  server.use(...pptHandlers);
  setViewport(1600);
});

afterEach(() => {
  cleanup();
  setViewport(1024);
});

function succeedGenerate() {
  server.use(
    http.get(`${MOCK_BASE}/ppt/projects/:projectId`, ({ params }) =>
      HttpResponse.json({
        id: String(params.projectId),
        conversation_id: '00000000-0000-4000-8000-000000000001',
        step: 'generate',
        scope: {
          book_title: '虚构书稿',
          audience: '团队分享',
          pages: 12,
          focus_chapters: ['第1章'],
        },
        template_id: 'candy_purple',
        status: 'succeeded',
        stale_flags: {},
        file_expires_at: '2026-11-27T00:00:00.000Z',
        download_url_expires_at: '2026-11-04T00:00:00.000Z',
        error: null,
      }),
    ),
  );
}

async function openWide() {
  const created = await createConversation({ type: 'reading', book_title: '深度工作' });
  nav.reset(`c=${created.id}`);
  renderWithProviders(<ReadingScreen />);
  fireEvent.click(await screen.findByRole('button', { name: '制作 PPT' }));
  const root = await screen.findByTestId('ppt-panel');
  await waitFor(() => expect(root.getAttribute('data-project')).toBeTruthy());
  return root;
}

async function throughTemplate(root: HTMLElement) {
  fireEvent.click(within(root).getByRole('button', { name: '第1章' }));
  fireEvent.click(within(root).getByRole('button', { name: '确认范围' }));
  fireEvent.click(within(root).getByRole('button', { name: '下一步：生成大纲' }));
  await within(root).findByRole('button', { name: '下一步：选模板' });
  fireEvent.click(within(root).getByRole('button', { name: '下一步：选模板' }));
  await within(root).findByRole('radio', { name: '糖果紫' });
}

async function toGenerate(root: HTMLElement) {
  await throughTemplate(root);
  fireEvent.click(within(root).getByRole('button', { name: '4 生成' }));
  await waitFor(() => expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('4'));
}

async function finishGenerate(root: HTMLElement) {
  await toGenerate(root);
  succeedGenerate();
  fireEvent.click(within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '生成' }));
  await screen.findByRole('region', { name: 'PPT 已生成' });
}

describe('PptPanel', () => {
  it('AC-12-1 点击制作 PPT 后面板停在第 1 步', async () => {
    const root = await openWide();
    expect(root.getAttribute('data-step')).toBe('1');
    expect(within(root).getByRole('button', { name: '1 范围' }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(root.closest('aside')?.className).toContain('w-80');
    expect(await screen.findByText('PPT 生成 今日剩余 2/3')).toBeTruthy();
    expect(within(root).getByTestId('scope-card')).toBeTruthy();
  });

  it('AC-12-1 窄屏打开折叠后面板仍停在第 1 步', async () => {
    setViewport(390);
    const created = await createConversation({ type: 'reading', book_title: '深度工作' });
    nav.reset(`c=${created.id}`);
    renderWithProviders(<ReadingScreen />);
    fireEvent.click(await screen.findByRole('button', { name: '制作 PPT' }));
    const fold = await screen.findByTestId('narrow-ppt');
    expect(screen.queryByTestId('ppt-panel')).toBeNull();
    fireEvent.click(within(fold).getByRole('button', { name: '制作 PPT' }));
    const root = await screen.findByTestId('ppt-panel');
    expect(root.getAttribute('data-step')).toBe('1');
    expect(fold.contains(root)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('aside.w-80')).toBeNull();
  });

  it('AC-12-3 范围、大纲、模板、生成整条链路可走完', async () => {
    const root = await openWide();
    await finishGenerate(root);
    expect(
      mockPpt.calls.some((call) => call.method === 'POST' && call.path.endsWith('/generate')),
    ).toBe(true);
    expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('4');
  });

  it('AC-12-3 回到第 1 步后章节和大纲都还在', async () => {
    const root = await openWide();
    await toGenerate(root);
    fireEvent.click(within(root).getByRole('button', { name: '1 范围' }));
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('1'),
    );
    expect(
      within(screen.getByTestId('ppt-panel'))
        .getByRole('button', { name: '第1章' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(
      within(screen.getByTestId('ppt-step-bar')).getByRole('button', { name: '2 大纲' }),
    );
    const title = (await within(screen.getByTestId('ppt-panel')).findByRole('textbox', {
      name: '第1页标题',
    })) as HTMLInputElement;
    expect(title.value).toBe('第1页');
  });

  it('AC-12-7 今日剩余 0 次时生成按钮置灰并提示 quota.exhausted', async () => {
    server.use(
      http.get(`${MOCK_BASE}/quota`, () =>
        HttpResponse.json({
          date: '2026-10-28',
          reset_at: '2026-10-28T16:00:00.000Z',
          items: [
            { key: 'qa_daily', used: 0, reserved: 0, limit: 50, remaining: 50, warn80: false },
            { key: 'ppt_daily', used: 3, reserved: 0, limit: 3, remaining: 0, warn80: false },
          ],
        }),
      ),
    );
    const root = await openWide();
    await toGenerate(root);
    expect(await screen.findByText('PPT 生成 今日剩余 0/3')).toBeTruthy();
    const button = within(screen.getByTestId('ppt-panel')).getByRole('button', {
      name: '生成',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(mockPpt.calls.some((call) => call.path.endsWith('/generate'))).toBe(false);
    expect(
      within(screen.getByTestId('ppt-panel')).getByRole('alert').getAttribute('data-copy-key'),
    ).toBe('quota.exhausted');
  });

  it('AC-12-8 已生成后改范围，第 2–4 步为 S22，文案是 ppt.stale', async () => {
    const root = await openWide();
    await finishGenerate(root);
    fireEvent.click(
      within(screen.getByTestId('ppt-step-bar')).getByRole('button', { name: '1 范围' }),
    );
    fireEvent.click(
      within(screen.getByTestId('ppt-panel')).getByRole('radio', { name: '读书笔记' }),
    );
    const bar = screen.getByTestId('ppt-step-bar');
    for (const step of ['2', '3', '4']) {
      const item = bar.querySelector(`[data-step="${step}"]`);
      expect(item?.getAttribute('data-cell')).toBe('S22');
      expect(item?.getAttribute('data-copy-key')).toBe('ppt.stale');
    }
    const alert = within(screen.getByTestId('ppt-panel')).getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.stale');
    expect(alert.textContent).toBe('范围已修改，请重新确认大纲');
  });

  it('AC-12-11 未选模板时保存 candy_purple', async () => {
    const root = await openWide();
    await toGenerate(root);
    const saved = [...mockPpt.calls].reverse().find((call) => call.method === 'PATCH');
    expect(saved?.body).toMatchObject({ template_id: 'candy_purple' });
    expect(
      mockPpt.calls.some((call) => call.body && JSON.stringify(call.body).includes('ink_wash')),
    ).toBe(false);
  });
});
