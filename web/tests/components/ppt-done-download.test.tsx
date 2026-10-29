// @vitest-environment jsdom
/**
 * P13 ④ 下载按钮：POST /ppt/projects/{id}/download-link。
 * 410 按 details.reason 映射附录 F；429 key=ppt_link_reissue 用 ppt.link_limit。
 * 废弃的 GET /download 不调用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { PptDonePage } from '@/components/ppt/PptDonePage';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';

const ID = '11111111-1111-4111-8111-111111111111';
const DAY = 86_400_000;
const LINK = '*/api/v1/ppt/projects/:projectId/download-link';

const hits: string[] = [];
const toasts: string[] = [];
let opened: string[] = [];

function track(request: Request) {
  hits.push(`${request.method} ${new URL(request.url).pathname}`);
}

function linkPosts(): string[] {
  return hits.filter((line) => line === `POST /api/v1/ppt/projects/${ID}/download-link`);
}

function deprecatedGets(): string[] {
  return hits.filter((line) => /^GET /.test(line) && /\/download$/.test(line));
}

beforeEach(() => {
  hits.length = 0;
  toasts.length = 0;
  opened = [];
  server.events.on('request:start', ({ request }) => track(request));
  registerErrorSink({
    toast: (_text, key) => toasts.push(key),
    toLogin: () => toasts.push('login'),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function mockClick(
    this: HTMLAnchorElement,
  ) {
    opened.push(this.href);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.events.removeAllListeners();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

function futureExpiry(): string {
  return new Date(Date.now() + 3 * DAY).toISOString();
}

function renderOpen(extra?: { onRegenerate?: () => void; onSaveOutline?: () => void }) {
  return renderPage(futureExpiry(), extra);
}

function renderPage(
  downloadUrlExpiresAt: string | null,
  extra?: { onRegenerate?: () => void; onSaveOutline?: () => void },
) {
  return render(
    <PptDonePage
      projectId={ID}
      pages={12}
      elapsed="2 分钟"
      downloadUrlExpiresAt={downloadUrlExpiresAt}
      onRegenerate={extra?.onRegenerate}
      onSaveOutline={extra?.onSaveOutline}
    />,
  );
}

describe('PPT 完成页下载', () => {
  it('AC-12-9 入口期内点下载现签，再点重新现签，不调用 GET /download，不计生成', async () => {
    const urls = [
      'https://files.local/ppt/one.pptx?exp=1',
      'https://files.local/ppt/two.pptx?exp=2',
    ];
    let n = 0;
    server.use(
      http.post(LINK, () => {
        const url = urls[n] ?? urls[1];
        n += 1;
        return HttpResponse.json({
          url,
          expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        });
      }),
    );
    renderOpen();
    const download = screen.getByRole('button', { name: '下载 .pptx' });
    expect(download.textContent).toBe('下载');
    expect(screen.getByText('12 页 · 用时 2 分钟')).toBeTruthy();
    expect(screen.getByText('文件保留 30 天 · 下载入口还剩 3 天')).toBeTruthy();
    expect(screen.getByText('每次点击都会临时生成下载链接，不提供长期链接')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /下载/ }));
    await waitFor(() => expect(opened).toHaveLength(1));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /下载/ }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: /下载/ }));
    await waitFor(() => expect(opened).toHaveLength(2));

    expect(opened[0]).toContain('one.pptx');
    expect(opened[1]).toContain('two.pptx');
    expect(opened[0]).not.toBe(opened[1]);
    expect(linkPosts()).toHaveLength(2);
    expect(deprecatedGets()).toEqual([]);
    expect(hits.some((line) => line.includes('/generate'))).toBe(false);
    expect(screen.getByRole('button', { name: /下载/ }).getAttribute('href')).toBeNull();
    expect(document.querySelector('a[href*="files.local"]')).toBeNull();
  });

  it('AC-12-9 生成已过 7 天不显示下载，提示 ppt.link_expired，下载区换成重新生成', async () => {
    const onRegenerate = vi.fn();
    const onSaveOutline = vi.fn();
    renderPage(new Date(Date.now() - 60_000).toISOString(), { onRegenerate, onSaveOutline });

    expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.link_expired');
    expect(alert.textContent).toBe(t('ppt.link_expired'));
    expect(alert.getAttribute('data-cell')).toBe('P13 ④「生成 7 天后」');
    expect(screen.queryByText(/下载入口还剩/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    fireEvent.click(screen.getByRole('button', { name: '大纲存入知识库' }));
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(onSaveOutline).toHaveBeenCalledTimes(1);
    expect(hits).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('AC-12-12 第 8 天与第 31 天 410 entry_closed 提示 ppt.link_expired，不打开签名链接', async () => {
    for (const day of ['第 8 天', '第 31 天']) {
      cleanup();
      opened = [];
      hits.length = 0;
      server.use(http.post(LINK, () => err(410, 'GONE', { reason: 'entry_closed' })));
      renderOpen();
      fireEvent.click(screen.getByRole('button', { name: /下载/ }));
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key'), day).toBe('ppt.link_expired');
      expect(alert.textContent).toBe(t('ppt.link_expired'));
      expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
      expect(screen.getByRole('button', { name: '重新生成' })).toBeTruthy();
      expect(opened, day).toEqual([]);
      expect(linkPosts(), day).toHaveLength(1);
      expect(deprecatedGets(), day).toEqual([]);
    }
  });

  it('AC-12-12 入口期内文件缺失提示 ppt.file_deleted，并保留重新生成', async () => {
    server.use(http.post(LINK, () => err(410, 'GONE', { reason: 'file_deleted' })));
    renderOpen();
    fireEvent.click(screen.getByRole('button', { name: /下载/ }));
    const alert = await screen.findByRole('alert');
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /下载/ }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.file_deleted');
    expect(alert.textContent).toBe(t('ppt.file_deleted'));
    expect(alert.getAttribute('data-cell')).toBe('P13 ④「文件已清理」');
    expect(screen.getByRole('button', { name: '重新生成' })).toBeTruthy();
    expect(opened).toEqual([]);
    expect(linkPosts()).toHaveLength(1);
    expect(deprecatedGets()).toEqual([]);
  });

  it('AC-G-13 第 11 次现签 429 ppt_link_reissue 行内提示 ppt.link_limit，不用 quota.exhausted', async () => {
    server.use(http.post(LINK, () => err(429, 'QUOTA_EXCEEDED', { key: 'ppt_link_reissue' })));
    renderOpen();
    fireEvent.click(screen.getByRole('button', { name: /下载/ }));
    const alert = await screen.findByRole('alert');
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /下载/ }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(alert.getAttribute('data-copy-key')).toBe('ppt.link_limit');
    expect(alert.textContent).toBe(t('ppt.link_limit'));
    expect(alert.getAttribute('data-cell')).toBe('P13 ④「下载达上限」');
    expect(document.querySelector('[data-copy-key="quota.exhausted"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(toasts).toEqual([]);
    expect(opened).toEqual([]);
    expect(linkPosts()).toHaveLength(1);
    expect(deprecatedGets()).toEqual([]);
  });

  // openapi 将 GET /ppt/projects/{projectId}/download 标为废弃，一期不实现。mock 返回 404。
  it('DEFECT: 废弃的 GET /ppt/projects/{id}/download 不应被实现', async () => {
    const res = await fetch(`/api/v1/ppt/projects/${ID}/download`);
    expect(res.status).toBe(404);
  });
});
