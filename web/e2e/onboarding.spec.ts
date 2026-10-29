/**
 * T47-04：引导分支。浏览器 MSW，只在 Chromium 上跑。
 * 登录用 e2e/helpers/login.ts。不重复 smoke.spec.ts 的 AC-03-1（只选数据仓库）。
 * 重登再发一次验证码。第二次 OTP 带 x-mock-scenario=cooldown_elapsed，
 * 等同单测把 mock 时钟拨过 60 秒冷却。不整页跳转，避免丢掉内存里的会话。
 * 不改可见文案。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { OTP, verify } from './helpers/login';

const BIGDATA_CATEGORIES = [
  'Hadoop/HDFS',
  'Hive',
  'Spark',
  'Flink',
  'Kafka',
  'HBase',
  '调度与运维',
  '项目经验',
];

/** 附录 F onboarding.need_role。 */
const NEED_ROLE = '至少选择 1 个岗位才能进入';

const categoryNames = (page: Page) => page.getByTestId('category-item').locator('span.break-words');

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function onboardingPost(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/me/onboarding',
  );
}

/** 只给之后的 POST /auth/otp 加上冷却已过。当前页的 fetch，不整页重载。 */
async function armCooldownElapsed(page: Page) {
  await page.evaluate(() => {
    const host = window as Window & { __laojiCooldownArmed?: boolean };
    if (host.__laojiCooldownArmed) return;
    host.__laojiCooldownArmed = true;
    const orig = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (method !== 'POST' || !url.includes('/auth/otp')) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-mock-scenario', 'cooldown_elapsed');
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

/** 已在 /login。不 goto，会话和 mock 用户都留在这一页。 */
async function verifyAgain(page: Page, email: string): Promise<Response> {
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill(email);
  const send = dialog.getByTestId('send-code');
  await expect(send).toHaveText('获取验证码');
  await expect(send).toBeEnabled();
  await armCooldownElapsed(page);
  const otp = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/auth/otp',
  );
  await send.click();
  const sent = await otp;
  expect(sent.status()).toBe(204);
  expect(sent.request().headers()['x-mock-scenario']).toBe('cooldown_elapsed');
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/auth/verify',
  );
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  return pending;
}

test('AC-03-4 不选岗位时主按钮置灰并提示 onboarding.need_role', async ({ page }) => {
  await verify(page, 'new@example.com');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /大数据开发/ })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /^数据开发/ })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /数据仓库/ })).not.toBeChecked();

  const confirm = page.getByTestId('onboarding-confirm');
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveAttribute('aria-disabled', 'true');
  await expect(confirm).toHaveCSS('opacity', '0.5');
  const hint = page.locator('[data-copy-key="onboarding.need_role"]');
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(NEED_ROLE);
  await expect(hint).toHaveAttribute('data-cell', 'S28');
  await expect(page).toHaveURL(/\/onboarding$/);
});

test('AC-03-3 只选大数据开发后有 8 个分类，且与卡面数字一致', async ({ page }) => {
  await verify(page, 'new@example.com');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  const card = page.getByRole('checkbox', { name: /大数据开发/ });
  const face = (await card.innerText()).replace(/\s+/g, ' ');
  const matched = face.match(/生成空间 \+ (\d+) 个默认分类/);
  expect(matched?.[1]).toBeTruthy();
  const cardCount = Number(matched![1]);
  expect(cardCount).toBe(BIGDATA_CATEGORIES.length);

  await expect(page.getByRole('checkbox', { name: /^数据开发/ })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /数据仓库/ })).not.toBeChecked();
  await card.click();
  await expect(card).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /^数据开发/ })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /数据仓库/ })).not.toBeChecked();

  const pending = onboardingPost(page);
  await page.getByTestId('onboarding-confirm').click();
  const res = await pending;
  expect(res.ok()).toBe(true);
  expect(res.request().postDataJSON()).toEqual({ roles: ['bigdata'] });
  const spaces = (await res.json()) as { name: string; type: string }[];
  expect(spaces.map((space) => space.name)).toEqual(['大数据开发', '读书']);
  expect(spaces.map((space) => space.type)).toEqual(['role', 'reading']);

  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByTestId('space-item')).toHaveCount(2);
  await page.getByTestId('space-item').filter({ hasText: '大数据开发' }).click();
  await expect(categoryNames(page)).toHaveCount(cardCount);
  await expect(categoryNames(page)).toHaveText(BIGDATA_CATEGORIES);
  await page.getByTestId('space-item').filter({ hasText: '读书' }).click();
  await expect(page.locator('[data-page="P04"] h1')).toContainText('读书');
  await expect(categoryNames(page)).toHaveCount(0);
});

test('AC-03-2 跳过只留下读书空间，P04 空态，再次登录不再进入引导', async ({ page }) => {
  const email = 'demo@example.com';
  await verify(page, email);
  await expect(page.locator('[data-page="P03"]')).toBeVisible();

  const pending = onboardingPost(page);
  await page.getByTestId('onboarding-skip').click();
  const res = await pending;
  expect(res.ok()).toBe(true);
  expect(res.request().postDataJSON()).toEqual({ roles: [] });
  const spaces = (await res.json()) as { name: string; type: string; is_system?: boolean }[];
  expect(spaces.map((space) => space.name)).toEqual(['读书']);
  expect(spaces.map((space) => space.type)).toEqual(['reading']);
  expect(spaces.map((space) => space.is_system)).toEqual([true]);

  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page).toHaveURL(/\/knowledge/);
  const items = page.getByTestId('space-item');
  await expect(items).toHaveCount(1);
  await expect(items).toContainText('读书');
  await expect(items).toContainText('系统空间');
  await expect(items).toContainText('0');
  await expect(categoryNames(page)).toHaveCount(0);
  await expect(page.locator('[data-page="P04"] h1')).toContainText('读书');
  await expect(page.locator('[data-cell="S5"]')).toBeVisible();
  await expect(page.getByText('当前分类还没有条目')).toBeVisible();
  await expect(page.getByTestId('first-entry')).toBeVisible();
  await expect(page.getByTestId('entry-card')).toHaveCount(0);
  await expect(page.getByText('还没有空间，先建一个吧')).toHaveCount(0);

  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出登录' }).click();
  await page
    .getByRole('dialog', { name: '退出登录' })
    .getByRole('button', { name: '退出登录' })
    .click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/login');

  const again = await verifyAgain(page, email);
  expect(again.ok()).toBe(true);
  const body = (await again.json()) as { is_new_user: boolean; onboarded: boolean };
  expect(body).toMatchObject({ is_new_user: false, onboarded: true });
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page).toHaveURL(/\/knowledge/);
  await expect(page).not.toHaveURL(/\/onboarding/);
  await expect(page.getByRole('heading', { name: '嗨，先选一下你的目标岗位' })).toHaveCount(0);
  await expect(page.getByTestId('onboarding-skip')).toHaveCount(0);
  await expect(page.getByTestId('space-item')).toHaveCount(1);
  await expect(page.getByTestId('space-item')).toContainText('读书');
});
