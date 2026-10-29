/**
 * T47-05：空间护栏。浏览器 MSW，只在 Chromium 上跑。
 * AC-04-3 已有 20 个空间时「新建空间」置灰并提示 space.limit。
 * AC-04-4 读书系统空间没有删除入口。
 * AC-04-6 删除空间时输入的空间名不对，确认不可用。
 * 不重复 kb-crud 的改名、软删主路径，也不覆盖 AC-04-1 / AC-04-2。
 * 登录用 e2e/helpers/login.ts。选择器用 getByRole。
 */
import { expect, test, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

const LIMIT = COPY['space.limit'];
const SEEDED = '数据开发';
const READING = /读书 · 系统空间/;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

/** 只给 GET /spaces 加场景头。MSW 看的是页面 fetch，Playwright 的额外头进不了 worker。 */
async function armSpaces20(page: Page) {
  await page.addInitScript(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      let path = '';
      try {
        path = new URL(url, location.origin).pathname;
      } catch {
        return orig(input, init);
      }
      if (method !== 'GET' || path !== '/api/v1/spaces') return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-kb-scenario', 'spaces_20');
      return orig(input, { ...init, headers });
    };
  });
}

function spaceLinks(page: Page) {
  return page.getByRole('link', { name: / · (系统空间|岗位空间|自定义空间)/ });
}

test('AC-04-3 已有 20 个空间时新建置灰并提示 space.limit', async ({ page }) => {
  expect(LIMIT).toBe('已达到 20 个空间上限');
  await armSpaces20(page);
  await loginOnboarded(page);
  await expect(spaceLinks(page)).toHaveCount(20);
  await expect(page.getByRole('button', { name: '新建空间', exact: true })).toBeDisabled();
  const alert = page.getByRole('alert').filter({ hasText: LIMIT });
  await expect(alert).toHaveCount(1);
  await expect(alert).toHaveAttribute('data-copy-key', 'space.limit');
  await expect(alert).toHaveAttribute('data-cell', 'S12');
  await expect(page.getByRole('dialog', { name: '新建空间' })).toHaveCount(0);
});

test('AC-04-4 读书系统空间没有删除入口', async ({ page }) => {
  await armSpaces20(page);
  await loginOnboarded(page);
  const reading = page.getByRole('link', { name: READING });
  await expect(reading).toBeVisible();
  await reading.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('读书');
  await expect(page.getByRole('button', { name: '删除空间', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重命名 读书' })).toBeVisible();
});

test('AC-04-6 删除空间输入错误的空间名时确认不可用', async ({ page }) => {
  const deletes: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === 'DELETE' && /^\/api\/v1\/spaces\/[^/]+$/.test(path)) deletes.push(path);
  });
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: new RegExp(`${SEEDED} · 岗位空间`) })).toBeVisible();
  await page.getByRole('button', { name: '删除空间', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`删除空间「${SEEDED}」`);
  const confirm = dialog.getByRole('button', { name: '删除', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: '空间名' }).fill(`${SEEDED}x`);
  await expect(confirm).toBeDisabled();
  await expect(dialog).toBeVisible();
  expect(deletes).toEqual([]);
  await expect(page.getByRole('link', { name: new RegExp(`${SEEDED} · 岗位空间`) })).toBeVisible();
});
