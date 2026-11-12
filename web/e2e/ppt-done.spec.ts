/**
 * T43-09：PPT 完成页重新获取下载链接、超过 7 天、文件已删。
 * 浏览器 MSW。只在 Chromium 上跑。登录用 e2e/helpers/login.ts。
 * 读书页选择器与 T42-11 相同（getByRole / getByLabel）。
 * 走到完成页只是前置，不覆盖 ppt.spec 的选模板、改大纲和生成主路径。
 * 请求头只加在页面 fetch 上。下载文件由本 spec 的 route 返回：MSW 不拦截导航。
 */
import {
  expect,
  test,
  type Download,
  type Locator,
  type Page,
  type Response,
} from '@playwright/test';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { loginOnboarded } from './helpers/login';
import { pptDailyBadge } from './helpers/shell';

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
/** 附录 F ppt.link_expired。 */
const LINK_EXPIRED = '下载入口已关闭（生成超过 7 天），请重新生成';
/** 附录 F ppt.file_deleted。 */
const FILE_DELETED = '文件已被清理，请重新生成';
const DAY = 86_400_000;

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
type PptDaily = { used: number; remaining: number; limit: number };

test.use({ viewport: { width: 1440, height: 900 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function panel(page: Page) {
  return page.getByRole('region', { name: '制作 PPT' });
}

function doneRegion(page: Page) {
  return page.getByRole('region', { name: 'PPT 已生成' });
}

function isQuotaGet(response: Response) {
  if (response.request().method() !== 'GET') return false;
  try {
    return new URL(response.url()).pathname === '/api/v1/quota';
  } catch {
    return false;
  }
}

function isDownloadLink(response: Response) {
  return (
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname.endsWith('/download-link')
  );
}

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    const w = window as Window & { __laojiArm?: ArmRule[] };
    w.__laojiArm = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = (w.__laojiArm ?? []).find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (!hit) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const [key, value] of Object.entries(hit.headers)) headers.set(key, value);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    (window as Window & { __laojiArm?: ArmRule[] }).__laojiArm = next;
  }, rules);
}

function watchPptDaily(page: Page) {
  const rows: PptDaily[] = [];
  page.on('response', (response) => {
    if (!isQuotaGet(response)) return;
    void response
      .json()
      .then(
        (body: {
          items?: { key?: string; used?: number; remaining?: number; limit?: number }[];
        }) => {
          const row = body.items?.find((item) => item.key === 'ppt_daily');
          if (
            !row ||
            typeof row.used !== 'number' ||
            typeof row.remaining !== 'number' ||
            typeof row.limit !== 'number'
          ) {
            return;
          }
          rows.push({ used: row.used, remaining: row.remaining, limit: row.limit });
        },
      )
      .catch(() => undefined);
  });
  return rows;
}

function watchPptPaths(page: Page) {
  const lines: string[] = [];
  page.on('request', (req) => {
    let path = '';
    try {
      path = new URL(req.url()).pathname;
    } catch {
      return;
    }
    if (!path.includes('/api/v1/ppt/')) return;
    lines.push(`${req.method()} ${path}`);
  });
  return lines;
}

async function armPpt(page: Page, mode: 'complete' | 'expired') {
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': mode });
  await page.evaluate((next) => {
    const ppt = (window as Window & { __laojiMockPpt?: { e2e: string | null } }).__laojiMockPpt;
    if (!ppt) throw new Error('ppt mock missing');
    ppt.e2e = next;
  }, mode);
}

async function openReading(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '读书' })
    .click();
  const named = page.getByRole('button', { name: '新建读书会话', exact: true });
  if (await named.isVisible()) await named.click();
  else await page.getByRole('button', { name: '+ 新建读书会话' }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByLabel('书名').fill('虚构书稿');
  await dialog.getByRole('button', { name: '创建' }).click();
  const make = page.getByRole('button', { name: '制作 PPT' });
  await expect(make).toBeEnabled();
  await make.click();
  const root = panel(page);
  await expect(root).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
  return root;
}

/** 确认一章后走到第 4 步。不改标题，不改默认模板。 */
async function walkToGenerate(root: Locator) {
  await root.getByRole('button', { name: '第1章' }).click();
  await root.getByRole('button', { name: '确认范围' }).click();
  await root.getByRole('button', { name: '下一步：生成大纲' }).click();
  const toTemplate = root.getByRole('button', { name: '下一步：选模板' });
  await expect(toTemplate).toBeVisible();
  await toTemplate.click();
  const toGenerate = root.getByRole('button', { name: '下一步：生成' });
  await expect(toGenerate).toBeEnabled();
  await toGenerate.click();
  await expect(root.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
}

async function reachGenerate(page: Page, mode: 'complete' | 'expired') {
  const root = await openReading(page);
  await walkToGenerate(root);
  await armPpt(page, mode);
  return root;
}

async function acceptPptx(page: Page) {
  await page.context().route('https://example.invalid/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: PPTX,
      headers: { 'content-disposition': 'attachment; filename="outline.pptx"' },
      body: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    });
  });
}

function nextDownload(page: Page): Promise<Download> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timed out')), 15_000);
    const take = (download: Download) => {
      clearTimeout(timer);
      page.off('download', take);
      resolve(download);
    };
    page.on('download', take);
    page.once('popup', (popup) => popup.on('download', take));
  });
}

async function reissue(page: Page, button: Locator) {
  const pending = page.waitForResponse(isDownloadLink);
  const download = nextDownload(page);
  await button.click();
  const res = await pending;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { url?: string };
  expect(body.url).toMatch(/\.pptx(?:\?|$)/);
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pptx$/);
  await expect(button).toBeEnabled();
  return body.url ?? '';
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('完成页再次点下载会重新获取链接，ppt_daily 不增加', async ({ page }) => {
  test.setTimeout(90_000);
  const quota = watchPptDaily(page);
  const calls = watchPptPaths(page);
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'complete');
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const done = doneRegion(page);
  const button = done.getByRole('button', { name: '下载' });
  await expect(button).toBeVisible();
  await expect.poll(() => quota.length, { timeout: 20_000 }).toBeGreaterThan(0);
  const before = { ...quota[quota.length - 1]! };
  await expect(pptDailyBadge(page)).toHaveText(
    `${QUOTA_LABEL.ppt_daily} 今日剩余 ${before.remaining}/${before.limit}`,
  );

  const mark = calls.length;
  await acceptPptx(page);
  const first = await reissue(page, button);
  const second = await reissue(page, button);
  expect(first).toMatch(/\.pptx(?:\?|$)/);
  expect(second).toMatch(/\.pptx(?:\?|$)/);
  await expect(done.getByRole('link', { name: '下载' })).toHaveCount(0);

  const added = calls.slice(mark);
  expect(
    added.filter((line) => line.startsWith('POST ') && line.endsWith('/download-link')),
  ).toHaveLength(2);
  expect(added.filter((line) => line.endsWith('/generate'))).toEqual([]);
  expect(added.filter((line) => line.startsWith('GET ') && line.endsWith('/download'))).toEqual([]);

  const seen = quota.length;
  const again = page.waitForResponse(isQuotaGet);
  await page.evaluate(async () => {
    const res = await fetch('/api/v1/quota');
    if (!res.ok) throw new Error(`quota ${res.status}`);
  });
  await again;
  await expect.poll(() => quota.length).toBeGreaterThan(seen);
  for (const row of quota) {
    expect(row.used).toBe(before.used);
    expect(row.remaining).toBe(before.remaining);
    expect(row.limit).toBe(before.limit);
  }
  await expect(pptDailyBadge(page)).toHaveText(
    `${QUOTA_LABEL.ppt_daily} 今日剩余 ${before.remaining}/${before.limit}`,
  );
});

test('生成超过 7 天显示 ppt.link_expired', async ({ page }) => {
  test.setTimeout(90_000);
  const calls = watchPptPaths(page);
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'expired');
  const completed = page.waitForResponse(async (response) => {
    if (response.request().method() !== 'GET') return false;
    if (!/\/api\/v1\/ppt\/projects\/[^/]+$/.test(new URL(response.url()).pathname)) return false;
    const body = (await response.json()) as { status?: string };
    return body.status === 'succeeded';
  });
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const res = await completed;
  const project = (await res.json()) as {
    download_url_expires_at?: string;
    file_expires_at?: string;
  };
  expect(Date.parse(String(project.download_url_expires_at))).toBeLessThan(Date.now() - 7 * DAY);
  expect(Date.parse(String(project.file_expires_at))).toBeGreaterThan(Date.now());

  const done = doneRegion(page);
  await expect(done).toBeVisible();
  await expect(done.getByRole('button', { name: '下载' })).toHaveCount(0);
  const alert = done.getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.link_expired');
  await expect(alert).toHaveText(LINK_EXPIRED);
  await expect(done.getByRole('button', { name: '重新生成' })).toBeVisible();
  expect(calls.filter((line) => line.includes('/download-link'))).toEqual([]);
  expect(calls.filter((line) => line.startsWith('GET ') && line.endsWith('/download'))).toEqual([]);
});

test('文件已删显示 ppt.file_deleted', async ({ page }) => {
  test.setTimeout(90_000);
  const downloads: Download[] = [];
  page.on('download', (file) => downloads.push(file));
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'complete');
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const done = doneRegion(page);
  const button = done.getByRole('button', { name: '下载' });
  await expect(button).toBeEnabled();
  await arm(page, [
    {
      urlIncludes: '/download-link',
      method: 'POST',
      headers: { 'x-mock-scenario': 'ppt_file_deleted' },
    },
  ]);
  const denied = page.waitForResponse(isDownloadLink);
  await button.click();
  const res = await denied;
  expect(res.status()).toBe(410);
  const payload = (await res.json()) as { code?: string; details?: { reason?: string } };
  expect(payload.code).toBe('GONE');
  expect(payload.details?.reason).toBe('file_deleted');
  const alert = done.getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.file_deleted');
  await expect(alert).toHaveText(FILE_DELETED);
  await expect(button).toBeEnabled();
  await expect(done.getByRole('button', { name: '重新生成' })).toBeVisible();
  expect(downloads).toEqual([]);
});
