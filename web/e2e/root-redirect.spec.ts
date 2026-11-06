/**
 * T63-02：打开 / 由服务端转到 /knowledge。
 * 三种落点复用知识库 RouteGuard。浏览器 MSW，只在 Chromium 上跑。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded, verify } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function pathname(page: Page) {
  return new URL(page.url()).pathname;
}

test('已登录已引导打开 / 落到 /knowledge', async ({ page }) => {
  await loginOnboarded(page);
  await page.goto('/');
  await expect.poll(() => pathname(page)).toBe('/knowledge');
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByText('FE-1 脚手架')).toHaveCount(0);
});

test('未登录打开 / 落到 /login', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => pathname(page)).toBe('/login');
  await expect.poll(() => new URL(page.url()).searchParams.get('next')).toBe('/knowledge');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await expect(page.getByText('FE-1 脚手架')).toHaveCount(0);
});

test('未引导打开 / 落到 /onboarding', async ({ page }) => {
  await verify(page, 'new@example.com');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  await page.goto('/');
  await expect.poll(() => pathname(page)).toBe('/onboarding');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  await expect(page.getByText('FE-1 脚手架')).toHaveCount(0);
});
