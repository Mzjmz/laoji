/**
 * T39-05：/settings/export 发起导出、进行中、完成后下载 .md；
 * 过期链接 export.link_expired；配额不足 quota.exhausted。
 * 浏览器 MSW（playwright.config.ts）。登录步骤内联；T39-01 的 e2e/helpers/login.ts 尚未存在。
 * 请求头只加在页面 fetch 上。下载文件由本 spec 的 route 返回：MSW 不拦截导航。
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page, type Response } from '@playwright/test';
import { openSettings } from './helpers/shell';

const OTP = '123456';
const MARKDOWN = '# 星型模型和雪花模型的区别\n\n## 星型模型\n维度表不再拆分。\n';
/** 附录 F quota.exhausted，{功能}=导出。 */
const EXHAUSTED = '今天的导出次数用完了，明天 0 点（北京时间）恢复';
/** 附录 F export.link_expired。 */
const EXPIRED = '导出链接已过期';

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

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

async function fillCode(page: Page) {
  const code = page.getByRole('dialog').getByTestId('code');
  await code.click();
  await code.fill(OTP);
  await expect(code).toHaveValue(OTP);
}

/** 老用户。access token 在内存里，登录后用站内链接进设置，不整页 goto。 */
async function loginOld(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  await dialog.getByTestId('send-code').click();
  await fillCode(page);
  await expect(dialog.getByTestId('submit')).toBeEnabled();
  await dialog.getByTestId('submit').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function openExport(page: Page) {
  await openSettings(page);
  await expect(page.getByRole('heading', { name: '账号' })).toBeVisible();
  await page.getByRole('link', { name: '数据导出' }).click();
  await expect(page.getByRole('heading', { name: '数据导出' })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出' })).toBeEnabled();
}

function isJobGet(response: Response) {
  if (response.request().method() !== 'GET') return false;
  return /^\/api\/v1\/exports\/[^/]+$/.test(new URL(response.url()).pathname);
}

function nextDownload(page: Page): Promise<Download> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timeout')), 15_000);
    const take = (download: Download) => {
      clearTimeout(timer);
      resolve(download);
    };
    page.on('download', take);
    page.once('popup', (popup) => popup.on('download', take));
  });
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('发起导出后先处于进行中，完成后下载 .md', async ({ page }) => {
  await loginOld(page);
  await openExport(page);
  await page.context().route('**/export.md', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/markdown; charset=utf-8',
      headers: { 'content-disposition': 'attachment; filename="export.md"' },
      body: MARKDOWN,
    }),
  );

  const posted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/exports',
  );
  const generating = page.waitForResponse(
    (response) => isJobGet(response) && response.headers()['x-export-status'] === 'generating',
  );
  const succeeded = page.waitForResponse(
    (response) => isJobGet(response) && response.headers()['x-export-status'] === 'succeeded',
  );

  await page.getByRole('button', { name: '导出' }).click();
  const created = await posted;
  expect(created.status()).toBe(202);
  expect(created.request().postDataJSON()).toEqual({ scope: 'all' });
  expect((await created.json()) as { status?: string }).toMatchObject({ status: 'queued' });
  await expect(page.getByRole('button', { name: '导出' })).toBeDisabled();
  await expect(page.getByRole('link', { name: '下载' })).toHaveCount(0);

  await generating;
  await expect(page.getByRole('button', { name: '导出' })).toBeDisabled();
  await expect(page.getByRole('link', { name: '下载' })).toHaveCount(0);

  const done = await succeeded;
  const job = (await done.json()) as { status?: string; download_url?: string };
  expect(job.status).toBe('succeeded');
  expect(job.download_url).toMatch(/\.md$/);
  const link = page.getByRole('link', { name: '下载' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', /\/export\.md$/);

  const download = nextDownload(page);
  await link.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.md$/);
  const saved = await file.path();
  expect(saved).toBeTruthy();
  expect(await readFile(saved!, 'utf8')).toBe(MARKDOWN);
});

test('AC-14-4 点击过期链接显示 export.link_expired', async ({ page }) => {
  await loginOld(page);
  await openExport(page);
  const succeeded = page.waitForResponse(
    (response) => isJobGet(response) && response.headers()['x-export-status'] === 'succeeded',
  );
  await page.getByRole('button', { name: '导出' }).click();
  await succeeded;
  const link = page.getByRole('link', { name: '下载' });
  await expect(link).toBeVisible();

  await arm(page, [
    {
      urlIncludes: '/api/v1/exports/',
      method: 'GET',
      headers: { 'x-mock-scenario': 'export_expired' },
    },
  ]);
  const denied = page.waitForResponse(
    (response) =>
      isJobGet(response) && response.request().headers()['x-mock-scenario'] === 'export_expired',
  );
  await link.click();
  const res = await denied;
  expect(res.status()).toBe(410);
  expect((await res.json()) as { code?: string }).toMatchObject({ code: 'GONE' });
  const note = page.locator('[data-copy-key="export.link_expired"]');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(EXPIRED);
  await expect(page.getByRole('link', { name: '下载' })).toHaveCount(0);
});

test('AC-14-5 配额不足显示 quota.exhausted，导出按钮禁用', async ({ page }) => {
  await loginOld(page);
  await openExport(page);
  await arm(page, [
    {
      urlIncludes: '/api/v1/exports',
      method: 'POST',
      headers: { 'x-mock-scenario': 'export_quota' },
    },
  ]);
  const denied = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/exports',
  );
  await page.getByRole('button', { name: '导出' }).click();
  const res = await denied;
  expect(res.status() >= 400 && res.status() < 500).toBe(true);
  expect(res.status()).toBe(429);
  const payload = (await res.json()) as { code?: string; details?: { key?: string } };
  expect(payload.code).toBe('QUOTA_EXCEEDED');
  expect(payload.details?.key).toBe('export_daily');
  const note = page.locator('[data-copy-key="quota.exhausted"]');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(EXHAUSTED);
  await expect(page.getByRole('button', { name: '导出' })).toBeDisabled();
});
