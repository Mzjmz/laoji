/**
 * T84-04：未知地址返回 404，页面有附录 F common.not_found 和「回首页」。
 * 浏览器 MSW（3324）。只在 Chromium 上跑。不截图。
 */
import { expect, test } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

test('未知地址返回 404，显示 common.not_found 和回首页', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  const copy = page.locator('[data-copy-key="common.not_found"]');
  await expect(copy).toHaveText(COPY['common.not_found']);
  await expect(page.getByRole('link', { name: '回首页' })).toHaveAttribute('href', '/');
  await expect(page.locator('img[data-pose="notfound"]')).toHaveAttribute(
    'src',
    '/assets/xj-notfound.png',
  );
  await expect(page.getByText('This page could not be found')).toHaveCount(0);
  await expect(page.getByText('Application error')).toHaveCount(0);
});
