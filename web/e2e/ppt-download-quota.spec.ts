/**
 * T49-07：PPT 下载现签、入口关闭直调、当天第 11 次，以及额度卡 / warn80。
 * 浏览器 MSW，只在 Chromium。登录用 e2e/helpers/login.ts。
 * 不重复 T43-09：不测完成页连点两次重下、不测过期页的 ppt.link_expired、不测文件已删。
 * 请求头只加在页面 fetch 上。签名文件由本 spec 的 route 返回：MSW 不拦截导航。
 */
import { expect, test, type Download, type Locator, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const SIGN_HOST = 'https://storage.local.test/';
const DAY = 86_400_000;
/** 附录 F ppt.link_limit。 */
const LINK_LIMIT = '今天这个文件的下载次数已用完（每天 10 次），明天再来下载吧，不扣生成次数。';
/** 附录 F quota.warn80，{功能}=PPT 生成，n=3−2。 */
const PPT_WARN = '今天的PPT 生成还剩 1 次，明天 0 点恢复';
/** 附录 F quota.warn80，{功能}=导出，n=5−4。 */
const EXPORT_WARN = '今天的导出还剩 1 次，明天 0 点恢复';

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
type LinkBody = { url?: string; expires_at?: string; code?: string; details?: { reason?: string } };

test.use({ viewport: { width: 1440, height: 900 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const it = Object.assign(test, {
  fails(title: string, body: (args: { page: Page }) => Promise<void>) {
    test.fail(title, body);
  },
});

function panel(page: Page) {
  return page.getByRole('region', { name: '制作 PPT' });
}

function doneRegion(page: Page) {
  return page.getByRole('region', { name: 'PPT 已生成' });
}

function isDownloadLink(response: Response) {
  return (
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname.endsWith('/download-link')
  );
}

function isQuotaGet(response: Response) {
  return (
    response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/quota'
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
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': mode });
  return root;
}

async function projectId(root: Locator) {
  const id = await root.getAttribute('data-project');
  expect(id).toBeTruthy();
  return id ?? '';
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

async function acceptSignedPptx(page: Page) {
  await page.context().route(`${SIGN_HOST}**`, async (route) => {
    const exp = Number(new URL(route.request().url()).searchParams.get('exp'));
    if (!Number.isFinite(exp) || Date.now() >= exp) {
      await route.fulfill({ status: 403, body: 'expired' });
      return;
    }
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

async function postLink(page: Page, id: string) {
  return page.evaluate(async (projectId) => {
    const res = await fetch(`/api/v1/ppt/projects/${projectId}/download-link`, {
      method: 'POST',
      headers: { 'x-ppt-link': 'fresh' },
    });
    const body = (await res.json()) as LinkBody;
    return { status: res.status, body };
  }, id);
}

async function openSettings(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
}

test('AC-12-9(a) 7 天内点下载拿到 10 分钟现签链接，过期被拒后再点重新现签，不计 ppt_daily', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await installFetchArm(page);
  const calls = watchPptPaths(page);
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'complete');
  const completed = page.waitForResponse(async (response) => {
    if (response.request().method() !== 'GET') return false;
    if (!/\/api\/v1\/ppt\/projects\/[^/]+$/.test(new URL(response.url()).pathname)) return false;
    const body = (await response.json()) as { status?: string };
    return body.status === 'succeeded';
  });
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const polled = await completed;
  const project = (await polled.json()) as { download_url_expires_at?: string };
  expect(Date.parse(String(project.download_url_expires_at))).toBeGreaterThan(Date.now());
  const done = doneRegion(page);
  const button = done.getByRole('button', { name: '下载' });
  await expect(button).toBeVisible();
  await expect(root).toContainText(/PPT 生成 今日剩余 \d+\/\d+/);
  const quotaText = await root.locator('[data-quota="ppt_daily"]').innerText();

  await arm(page, [{ urlIncludes: '/download-link', method: 'POST', headers: { 'x-ppt-link': 'fresh' } }]);
  await acceptSignedPptx(page);
  const mark = calls.length;
  const pending = page.waitForResponse(isDownloadLink);
  const download = nextDownload(page);
  await button.click();
  const res = await pending;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as LinkBody;
  const expAt = Date.parse(String(body.expires_at));
  expect(expAt).toBeGreaterThan(Date.now() + 9 * 60 * 1000);
  expect(expAt).toBeLessThan(Date.now() + 11 * 60 * 1000);
  expect(body.url ?? '').toContain('/storage/v1/object/sign/ppt/');
  expect(body.url ?? '').not.toContain('files.local');
  expect(body.url ?? '').not.toContain('example.invalid');
  const signed = new URL(body.url ?? '');
  expect(Number(signed.searchParams.get('exp'))).toBe(expAt);
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pptx$/);

  const stale = new URL(body.url ?? '');
  stale.searchParams.set('exp', String(Date.now() - 1000));
  const checker = await page.context().newPage();
  const denied = await checker.goto(stale.toString());
  expect(denied?.status()).toBe(403);
  await checker.close();

  const again = page.waitForResponse(isDownloadLink);
  const second = nextDownload(page);
  await button.click();
  const reissued = await again;
  expect(reissued.ok()).toBe(true);
  const next = (await reissued.json()) as LinkBody;
  expect(next.url).not.toBe(body.url);
  expect(Date.parse(String(next.expires_at))).toBeGreaterThan(Date.now() + 9 * 60 * 1000);
  expect((await second).suggestedFilename()).toMatch(/\.pptx$/);
  await expect(done.getByRole('link', { name: '下载' })).toHaveCount(0);

  const added = calls.slice(mark);
  expect(added.filter((line) => line.startsWith('POST ') && line.endsWith('/download-link'))).toHaveLength(2);
  expect(added.filter((line) => line.endsWith('/generate'))).toEqual([]);
  expect(added.filter((line) => line.startsWith('GET ') && line.endsWith('/download'))).toEqual([]);
  await expect(root.locator('[data-quota="ppt_daily"]')).toHaveText(quotaText);
});

test('AC-12-12 第 8 天与第 31 天直调下载返回 410 entry_closed，不签链接', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'expired');
  const completed = page.waitForResponse(async (response) => {
    if (response.request().method() !== 'GET') return false;
    if (!/\/api\/v1\/ppt\/projects\/[^/]+$/.test(new URL(response.url()).pathname)) return false;
    const body = (await response.json()) as { status?: string };
    return body.status === 'succeeded';
  });
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const polled = await completed;
  const day8 = (await polled.json()) as { download_url_expires_at?: string; file_expires_at?: string };
  expect(Date.parse(String(day8.download_url_expires_at))).toBeLessThan(Date.now() - 7 * DAY);
  expect(Date.parse(String(day8.file_expires_at))).toBeGreaterThan(Date.now());
  const id = await projectId(root);

  const early = await postLink(page, id);
  expect(early.status).toBe(410);
  expect(early.body.code).toBe('GONE');
  expect(early.body.details?.reason).toBe('entry_closed');
  expect(early.body.url).toBeUndefined();

  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': 'day31' });
  const aged = await page.evaluate(async (projectId) => {
    const res = await fetch(`/api/v1/ppt/projects/${projectId}`);
    return (await res.json()) as { download_url_expires_at?: string; file_expires_at?: string };
  }, id);
  expect(Date.parse(String(aged.download_url_expires_at))).toBeLessThan(Date.now() - 7 * DAY);
  expect(Date.parse(String(aged.file_expires_at))).toBeLessThan(Date.now());
  const late = await postLink(page, id);
  expect(late.status).toBe(410);
  expect(late.body.code).toBe('GONE');
  expect(late.body.details?.reason).toBe('entry_closed');
  expect(late.body.url).toBeUndefined();
});

test('AC-G-13 当天第 11 次下载提示 ppt.link_limit，不计 ppt_daily', async ({ page }) => {
  test.setTimeout(90_000);
  await installFetchArm(page);
  const downloads: Download[] = [];
  page.on('download', (file) => downloads.push(file));
  await loginOnboarded(page);
  const root = await reachGenerate(page, 'complete');
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const done = doneRegion(page);
  const button = done.getByRole('button', { name: '下载' });
  await expect(button).toBeEnabled();
  await expect(root.locator('[data-quota="ppt_daily"]')).toContainText(/今日剩余 \d+\/\d+/);
  const quotaText = await root.locator('[data-quota="ppt_daily"]').innerText();
  const id = await projectId(root);

  for (let n = 1; n <= 10; n += 1) {
    const issued = await postLink(page, id);
    expect(issued.status, `第 ${n} 次`).toBe(200);
    expect(issued.body.url ?? '').toContain('/storage/v1/object/sign/ppt/');
  }
  await arm(page, [{ urlIncludes: '/download-link', method: 'POST', headers: { 'x-ppt-link': 'fresh' } }]);
  const denied = page.waitForResponse(isDownloadLink);
  await button.click();
  const res = await denied;
  expect(res.status()).toBe(429);
  const payload = (await res.json()) as { code?: string; details?: { key?: string } };
  expect(payload.code).toBe('QUOTA_EXCEEDED');
  expect(payload.details?.key).toBe('ppt_link_reissue');
  const alert = done.getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.link_limit');
  await expect(alert).toHaveText(LINK_LIMIT);
  await expect(done.locator('[data-copy-key="quota.exhausted"]')).toHaveCount(0);
  await expect(button).toBeEnabled();
  expect(downloads).toEqual([]);
  await expect(root.locator('[data-quota="ppt_daily"]')).toHaveText(quotaText);
});

test('AC-16-10 额度卡剩余等于上限减已结算减预留', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-ppt-quota': 'card' });
  await loginOnboarded(page);
  await openSettings(page);
  const card = page.getByRole('region', { name: '今日剩余额度' });
  const jobprep = card.locator('[data-quota-row="jobprep_daily"]');
  await expect(jobprep).toHaveAttribute('data-remaining', '2');
  await expect(jobprep).toHaveAttribute('data-used', '7');
  await expect(jobprep).toHaveAttribute('data-reserved', '1');
  await expect(jobprep).toHaveAttribute('data-limit', '10');
  await expect(jobprep).toContainText('2 / 10 剩余');
  await expect(jobprep).toContainText('已用 7');
  await expect(jobprep).toContainText('预留 1');
  await expect(jobprep.locator('[data-copy-key="quota.warn80"]')).toHaveCount(0);
  const ppt = card.locator('[data-quota-row="ppt_daily"]');
  await expect(ppt).toHaveAttribute('data-remaining', '1');
  await expect(ppt).toHaveAttribute('data-used', '1');
  await expect(ppt).toHaveAttribute('data-reserved', '1');
  await expect(ppt).toContainText('1 / 3 剩余');
  await expect(card.getByText('99')).toHaveCount(0);
});

test('AC-16-6 ppt 第 2 次结算后额度卡提示一次 quota.warn80', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setExtraHTTPHeaders({ 'x-ppt-quota': 'ppt', 'x-ppt-e2e': 'complete' });
  const quotaSeen = page.waitForResponse(isQuotaGet);
  await loginOnboarded(page);
  await quotaSeen;
  const fetchedAt = Date.now();
  const root = await openReading(page);
  await walkToGenerate(root);
  await expect(root.locator('[data-quota="ppt_daily"]')).toContainText('今日剩余 2/3');
  await expect(page.locator('[data-copy-key="quota.warn80"]')).toHaveCount(0);
  await root.getByRole('button', { name: '生成', exact: true }).click();
  await expect(doneRegion(page)).toBeVisible();
  const left = 32_000 - (Date.now() - fetchedAt);
  if (left > 0) await page.waitForTimeout(left);
  await openSettings(page);
  const row = page.locator('[data-quota-row="ppt_daily"]');
  await expect(row).toHaveAttribute('data-remaining', '1');
  await expect(row).toHaveAttribute('data-used', '2');
  await expect(row).toContainText('1 / 3 剩余');
  const warn = row.locator('[data-copy-key="quota.warn80"]');
  await expect(warn).toHaveCount(1);
  await expect(warn).toHaveText(PPT_WARN);
  await expect(page.locator('[data-copy-key="quota.warn80"]')).toHaveCount(1);
  await expect(page.getByText(EXPORT_WARN)).toHaveCount(0);
});

it.fails('AC-16-6 export 第 4 次结算后提示 quota.warn80', async ({ page }) => {
  // DEFECT: 导出结算跨过 80%（上限 5，第 4 次成功，剩余 1）后页面不出现附录 F quota.warn80。
  // ExportPanel 不读结算 warn80，额度卡不列出 export_daily。问答和整理会在结算响应里 toast。
  await page.setExtraHTTPHeaders({ 'x-ppt-quota': 'export' });
  await loginOnboarded(page);
  await page.getByRole('link', { name: '设置' }).click();
  await page.getByRole('link', { name: '数据导出' }).click();
  await expect(page.getByRole('heading', { name: '数据导出' })).toBeVisible();
  const posted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/exports',
  );
  await page.getByRole('button', { name: '导出' }).click();
  const created = await posted;
  expect(created.status()).toBe(202);
  await expect(page.locator('[data-copy-key="quota.warn80"]')).toHaveText(EXPORT_WARN, { timeout: 3_000 });
});
