/** T81-02 真邮件 OTP。MSW 关，不拦截 /api/v1。mock embedder：合成结果，只验证接线。 */
import { inflateRawSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { type Download, type Page } from '@playwright/test';
import { expect, test } from './account';
import { loadIsolatedGate } from './isolated-env';

const PORT = 38102;
const API_PORT = loadIsolatedGate().apiPort;
const SPACE = 'T8102空间';
const CATEGORY = 'T8102分类';
const TITLE = 'T8102标题';
const BODY = 'T8102正文甲乙';

type Gate = {
  email: string;
  sendAllowed: () => Promise<void>;
  releaseSend: () => void;
  newestCode: (sinceMs: number) => Promise<string>;
};

function allowLocal(page: Page) {
  page.on('request', (request) => {
    const raw = request.url();
    if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('about:')) return;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('blocked url');
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error(`blocked host ${url.hostname}`);
    }
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (port !== PORT && port !== API_PORT) throw new Error(`blocked port ${port}`);
  });
}

function api(
  response: { url: () => string; request: () => { method: () => string } },
  method: string,
  path: string,
) {
  return response.request().method() === method && new URL(response.url()).pathname === path;
}

async function login(page: Page, account: Gate): Promise<number> {
  await account.sendAllowed();
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill(account.email);
  const send = dialog.getByTestId('send-code');
  await expect(send).toBeEnabled();
  const since = Date.now();
  const pending = page.waitForResponse((response) => api(response, 'POST', '/api/v1/auth/otp'));
  await send.click();
  const sent = await pending;
  if (sent.status() !== 204) {
    account.releaseSend();
    throw new Error(`otp status ${sent.status()}`);
  }
  const code = await account.newestCode(since);
  const verifying = page.waitForResponse((response) =>
    api(response, 'POST', '/api/v1/auth/verify'),
  );
  await dialog.getByTestId('code').fill(code);
  await dialog.getByTestId('submit').click();
  const verified = await verifying;
  if (!verified.ok()) throw new Error(`verify status ${verified.status()}`);
  return since;
}

async function quota(page: Page) {
  const row = page.locator('[data-quota-row="export_daily"]');
  await expect(row).toBeVisible();
  return {
    used: await row.getAttribute('data-used'),
    reserved: await row.getAttribute('data-reserved'),
  };
}

async function bodyPresent(page: Page) {
  const node = page.getByTestId('detail-content');
  await expect.poll(async () => (await node.innerText()).includes(BODY)).toBe(true);
}

function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    throw new Error('download url unreadable');
  }
}

function unzip(buf: Buffer): string[] {
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('zip magic');
  const texts: string[] = [];
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8);
    const size = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extra = buf.readUInt16LE(offset + 28);
    const nameAt = offset + 30;
    const name = buf.subarray(nameAt, nameAt + nameLen).toString('utf8');
    const dataAt = nameAt + nameLen + extra;
    const compressed = buf.subarray(dataAt, dataAt + size);
    const raw = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed) : null;
    if (!raw) throw new Error(`zip method ${method}`);
    if (name.endsWith('.md')) texts.push(raw.toString('utf8'));
    offset = dataAt + size;
  }
  return texts;
}

async function readZip(page: Page): Promise<Buffer> {
  const found = new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('zip wait timeout')), 30_000);
    const take = (buf: Buffer) => {
      clearTimeout(timer);
      resolve(buf);
    };
    const onDownload = (download: Download) => {
      void download
        .path()
        .then((file) => {
          if (!file) throw new Error('zip path missing');
          const host = hostOf(download.url());
          if (host !== '127.0.0.1' && host !== 'localhost')
            throw new Error(`download host ${host}`);
          return readFile(file);
        })
        .then((buf) => {
          if (buf) take(buf);
        })
        .catch((error: unknown) =>
          reject(error instanceof Error ? error : new Error('zip read failed')),
        );
    };
    page.on('download', onDownload);
    page.context().on('page', (popup) => {
      popup.on('download', onDownload);
      popup.on('response', (response) => {
        const type = response.headers()['content-type'] ?? '';
        if (!type.includes('zip') && !type.includes('octet-stream')) return;
        const host = hostOf(response.url());
        if (host !== '127.0.0.1' && host !== 'localhost') {
          reject(new Error(`download host ${host}`));
          return;
        }
        void response
          .body()
          .then(take)
          .catch(() => undefined);
      });
    });
  });
  await page.getByRole('link', { name: '下载' }).click();
  return found;
}

test('邮件登录到知识库 ZIP 再登录', async ({ page, account }) => {
  test.info().annotations.push({
    type: 'model',
    description: 'mock embedder；合成结果，只验证接线；browser-MSW=false',
  });
  allowLocal(page);
  let entryId = '';
  let sentAt = 0;

  await test.step('首次邮件登录并进入引导', async () => {
    sentAt = await login(page, account);
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.locator('[data-page="P03"]')).toBeVisible();
  });

  await test.step('完成引导', async () => {
    await page.getByRole('checkbox', { name: /数据仓库/ }).click();
    const pending = page.waitForResponse((response) =>
      api(response, 'POST', '/api/v1/me/onboarding'),
    );
    await page.getByTestId('onboarding-confirm').click();
    const done = await pending;
    if (!done.ok()) throw new Error(`onboarding status ${done.status()}`);
    await expect(page.locator('[data-page="P04"]')).toBeVisible();
  });

  await test.step('新建空间分类和条目', async () => {
    await page.getByTestId('nav-create-space').click();
    await page.getByTestId('space-name').fill(SPACE);
    await page.getByTestId('create-space-submit').click();
    await expect(page.locator('[data-page="P04"] h1')).toContainText(SPACE);
    await page.getByTestId('new-category').click();
    await page.getByTestId('new-category-name').fill(CATEGORY);
    await page.getByTestId('new-category-submit').click();
    await page.getByTestId('category-item').filter({ hasText: CATEGORY }).click();
    await page.getByTestId('first-entry').click();
    await page.getByTestId('drawer-space').selectOption({ label: SPACE });
    const category = page.getByTestId('drawer-category');
    await expect(category.locator('option', { hasText: CATEGORY })).toHaveCount(1);
    await category.selectOption({ label: CATEGORY });
    await page.getByTestId('drawer-title').fill(TITLE);
    await page.getByTestId('drawer-text').fill(BODY);
    const pending = page.waitForResponse((response) => api(response, 'POST', '/api/v1/entries'));
    await page.getByTestId('direct-save').click();
    const created = await pending;
    if (created.status() !== 201) throw new Error(`entry status ${created.status()}`);
    const payload = (await created.json()) as { id?: string };
    if (!payload.id) throw new Error('entry id missing');
    entryId = payload.id;
    await expect(page.getByTestId('entry-card').filter({ hasText: TITLE })).toBeVisible();
  });

  await test.step('刷新后同 id 正文仍在', async () => {
    await page.reload();
    await expect(page.locator('[data-page="P04"]')).toBeVisible();
    await page.getByRole('link', { name: TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${entryId}$`));
    await expect(page.getByTestId('detail-title')).toHaveText(TITLE);
    await bodyPresent(page);
  });

  await test.step('导出前额度未扣', async () => {
    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '设置' })
      .click();
    const before = await quota(page);
    if (before.used !== '0' || before.reserved !== '0') {
      throw new Error(`quota before used=${before.used} reserved=${before.reserved}`);
    }
  });

  await test.step('导出轮询并下载 ZIP', async () => {
    await page.getByRole('link', { name: '数据导出' }).click();
    await expect(page.getByRole('heading', { name: '数据导出' })).toBeVisible();
    const button = page.getByRole('button', { name: '导出' });
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.getByRole('link', { name: '下载' })).toBeVisible({ timeout: 90_000 });
    const buf = await readZip(page);
    if (buf.length <= 22) throw new Error(`zip bytes ${buf.length}`);
    if (!unzip(buf).some((item) => item.includes(TITLE) && item.includes(BODY))) {
      throw new Error('zip missing created entry');
    }
  });

  await test.step('退出后刷新回登录且会话无效', async () => {
    await page.goto('/settings');
    const after = await quota(page);
    if (after.used !== '1' || after.reserved !== '0') {
      throw new Error(`quota after used=${after.used} reserved=${after.reserved}`);
    }
    await page.getByTestId('settings-logout').click();
    await page.getByTestId('settings-logout-confirm').click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
    await page.reload();
    await expect(page.getByTestId('email-login')).toBeVisible();
    const refresh = await page.request.post('/api/v1/auth/refresh');
    if (refresh.status() !== 401) throw new Error(`refresh after logout ${refresh.status()}`);
    const me = await page.request.get('/api/v1/me');
    if (me.status() !== 401) throw new Error(`me after logout ${me.status()}`);
  });

  await test.step('再次登录后条目仍在且只扣一次', async () => {
    const wait = sentAt + 65_000 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    await login(page, account);
    await expect(page.locator('[data-page="P04"]')).toBeVisible();
    await expect(page).not.toHaveURL(/\/onboarding/);
    await page.getByTestId('space-item').filter({ hasText: SPACE }).click();
    await page.getByTestId('category-item').filter({ hasText: CATEGORY }).click();
    await page.getByRole('link', { name: TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${entryId}$`));
    await bodyPresent(page);
    const ledger = await account.ledger(TITLE, BODY);
    if (!ledger.onboarded || ledger.entries !== 1 || ledger.entryId !== entryId) {
      throw new Error(`ledger entries=${ledger.entries} onboarded=${ledger.onboarded}`);
    }
    if (ledger.jobsSucceeded !== 1 || ledger.exportUsed !== 1 || ledger.exportReserved !== 0) {
      throw new Error(
        `charge jobs=${ledger.jobsSucceeded} used=${ledger.exportUsed} reserved=${ledger.exportReserved}`,
      );
    }
  });
});
