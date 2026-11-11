import type { Page } from '@playwright/test';

/** 设置在顶栏用户菜单里。主导航已经没有这一项。 */
export async function openSettings(page: Page) {
  await page.getByTestId('user-menu').click();
  await page.getByTestId('user-menu-settings').click();
}
