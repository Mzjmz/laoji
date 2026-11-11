import type { Locator, Page } from '@playwright/test';

/** 设置在顶栏用户菜单里。主导航已经没有这一项。 */
export async function openSettings(page: Page) {
  await page.getByTestId('user-menu').click();
  await page.getByTestId('user-menu-settings').click();
}

/** 读书页打开 PPT 后，ppt_daily 在顶栏 shell-quota。文案是 QuotaBadge：PPT 生成 今日剩余 n/m。 */
export function pptDailyBadge(page: Page): Locator {
  return page.getByTestId('shell-quota').locator('[data-quota="ppt_daily"]');
}
