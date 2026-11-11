// @vitest-environment jsdom
/**
 * 读书页「制作 PPT」跨页主流程：范围 → 大纲 → 模板 → 生成 → 完成页下载。
 * 200 打开本次签名 URL；410 entry_closed → ppt.link_expired；429 → ppt.link_limit。
 * 废弃的 GET /ppt/projects/{id}/download 全程不调用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { MOCK_BASE, err } from '@/mocks/utils';
import { nav } from '../chat-nav';
import { setViewport } from '../narrow';
import { renderWithProviders } from '../components/render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const DAY = 86_400_000;
const LINK = `${MOCK_BASE}/ppt/projects/:projectId/download-link`;
const SIGNED = 'https://files.example.test/ppt/fictional-flow.pptx?sig=q18';

const hits: string[] = [];
let opened: string[] = [];

function track(request: Request) {
  hits.push(`${request.method} ${new URL(request.url).pathname}`);
}

function linkPosts(): string[] {
  return hits.filter((line) => line.includes('/download-link'));
}

/** 只认以 /download 结尾的 GET，不把 POST /download-link 算进去。 */
function voidDownloadGets(): string[] {
  return hits.filter((line) => /^GET /.test(line) && /\/download$/.test(line));
}

function futureIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

beforeEach(() => {
  hits.length = 0;
  opened = [];
  nav.pathname = '/reading';
  nav.reset();
  mockPpt.reset();
  server.use(...pptHandlers);
  setViewport(1600);
  server.events.on('request:start', ({ request }) => track(request));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function mockClick(
    this: HTMLAnchorElement,
  ) {
    opened.push(this.href);
  });
});

afterEach(() => {
  cleanup();
  setViewport(1024);
  vi.restoreAllMocks();
  server.events.removeAllListeners();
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
        file_expires_at: futureIso(30 * DAY),
        download_url_expires_at: futureIso(3 * DAY),
        error: null,
      }),
    ),
  );
}

async function openReading() {
  const created = await createConversation({ type: 'reading', book_title: '星港手记' });
  nav.reset(`c=${created.id}`);
  renderWithProviders(<ReadingScreen />);
  fireEvent.click(await screen.findByRole('button', { name: '制作 PPT' }));
  const root = await screen.findByTestId('ppt-panel');
  await waitFor(() => expect(root.getAttribute('data-project')).toBeTruthy());
  return root;
}

/** 范围确认后依次进入大纲、模板、生成。停在第 4 步，尚未点「生成」。 */
async function walkFourSteps() {
  const root = await openReading();
  expect(root.getAttribute('data-step')).toBe('1');
  fireEvent.click(within(root).getByRole('button', { name: '第1章' }));
  fireEvent.click(within(root).getByRole('button', { name: '确认范围' }));
  fireEvent.click(within(root).getByRole('button', { name: '下一步：生成大纲' }));
  await within(root).findByRole('button', { name: '下一步：选模板' });
  expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('2');
  fireEvent.click(
    within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '下一步：选模板' }),
  );
  await within(screen.getByTestId('ppt-panel')).findByRole('radio', { name: '糖果紫' });
  expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('3');
  fireEvent.click(within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '4 生成' }));
  await waitFor(() => expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('4'));
}

async function finishOnDonePage() {
  await walkFourSteps();
  succeedGenerate();
  fireEvent.click(within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '生成' }));
  return screen.findByRole('region', { name: 'PPT 已生成' });
}

describe('读书页制作 PPT 到下载', () => {
  it('AC-12-1 读书页点制作 PPT 出现范围确认卡片，面板停在第 1 步', async () => {
    const root = await openReading();
    expect(root.getAttribute('data-step')).toBe('1');
    expect(within(root).getByRole('button', { name: '1 范围' }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(within(root).getByTestId('scope-card')).toBeTruthy();
    expect(root.closest('aside')?.className).toContain('w-80');
    expect(voidDownloadGets()).toEqual([]);
  });

  it('AC-12-3 四步走到生成后回到范围，章节和大纲都还在', async () => {
    await walkFourSteps();
    fireEvent.click(
      within(screen.getByTestId('ppt-panel')).getByRole('button', { name: '1 范围' }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('1'),
    );
    const back = screen.getByTestId('ppt-panel');
    expect(within(back).getByRole('button', { name: '第1章' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect((within(back).getByRole('spinbutton', { name: '页数' }) as HTMLInputElement).value).toBe(
      '12',
    );
    expect(
      (within(back).getByRole('radio', { name: '团队分享' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(within(back).getByTestId('scope-card').textContent).toContain('第1章');
    fireEvent.click(
      within(screen.getByTestId('ppt-step-bar')).getByRole('button', { name: '2 大纲' }),
    );
    const title = (await within(screen.getByTestId('ppt-panel')).findByRole('textbox', {
      name: '第1页标题',
    })) as HTMLInputElement;
    expect(title.value).toBe('第1页');
    expect(voidDownloadGets()).toEqual([]);
  });

  it('AC-12-7 今日已生成 3 次时生成按钮置灰并提示 quota.exhausted', async () => {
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
    await walkFourSteps();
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
    expect(voidDownloadGets()).toEqual([]);
  });

  it('AC-12-9 四步完成后下载返回 200 并打开签名 URL，不调用 GET /download', async () => {
    server.use(
      http.post(LINK, () =>
        HttpResponse.json({
          url: SIGNED,
          expires_at: futureIso(10 * 60 * 1000),
        }),
      ),
    );
    const done = await finishOnDonePage();
    expect(screen.getByTestId('ppt-panel').getAttribute('data-step')).toBe('4');
    fireEvent.click(within(done).getByRole('button', { name: /下载/ }));
    await waitFor(() => expect(opened).toEqual([SIGNED]));
    expect(linkPosts()).toEqual([
      expect.stringMatching(/^POST \/api\/v1\/ppt\/projects\/.+\/download-link$/),
    ]);
    expect(voidDownloadGets()).toEqual([]);
    expect(document.querySelector('a[href*="fictional-flow.pptx"]')).toBeNull();
    expect(
      mockPpt.calls.some((call) => call.method === 'POST' && call.path.endsWith('/generate')),
    ).toBe(true);
  });

  it('AC-12-9 下载 410 entry_closed 显示 ppt.link_expired，不打开链接', async () => {
    server.use(http.post(LINK, () => err(410, 'GONE', { reason: 'entry_closed' })));
    const done = await finishOnDonePage();
    fireEvent.click(within(done).getByRole('button', { name: /下载/ }));
    const alert = await within(done).findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.link_expired');
    expect(alert.textContent).toBe(t('ppt.link_expired'));
    expect(within(done).queryByRole('button', { name: /下载/ })).toBeNull();
    expect(within(done).getByRole('button', { name: '重新生成' })).toBeTruthy();
    expect(opened).toEqual([]);
    expect(linkPosts()).toHaveLength(1);
    expect(voidDownloadGets()).toEqual([]);
  });

  it('AC-12-9 下载 429 ppt_link_reissue 显示 ppt.link_limit，不用 quota.exhausted', async () => {
    server.use(
      http.post(LINK, () => err(429, 'QUOTA_EXCEEDED', { key: 'ppt_link_reissue', limit: 10 })),
    );
    const done = await finishOnDonePage();
    fireEvent.click(within(done).getByRole('button', { name: /下载/ }));
    const alert = await within(done).findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.link_limit');
    expect(alert.textContent).toBe(t('ppt.link_limit'));
    expect(within(done).getByRole('button', { name: /下载/ })).toBeTruthy();
    expect(done.querySelector('[data-copy-key="quota.exhausted"]')).toBeNull();
    expect(opened).toEqual([]);
    expect(linkPosts()).toHaveLength(1);
    expect(voidDownloadGets()).toEqual([]);
  });
});
