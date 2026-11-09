/**
 * T85-02：3324 的 MSW 不是 bridge 试用，已登录页不显示 trial.bridge_notice。
 * 关于页不单独出现一行裸的 EMBEDDING_PROVIDER=mock。
 * 只在 Chromium 上跑。不连 3001，不改基线 PNG。
 */
import { expect, test } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '只在 Chromium 上跑');

test('MSW 已登录页不显示 bridge 试用提示条', async ({ page }) => {
  await loginOnboarded(page);
  await expect(page.getByTestId('trial-bridge-notice')).toHaveCount(0);

  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await page
    .getByRole('navigation', { name: '设置' })
    .getByRole('link', { name: '关于老己', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '关于老己', exact: true })).toBeVisible();
  await expect(page.locator('p', { hasText: /^EMBEDDING_PROVIDER=mock$/ })).toHaveCount(0);
});
