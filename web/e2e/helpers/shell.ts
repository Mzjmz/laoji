import { expect, type Locator, type Page } from '@playwright/test';

/** 设置在顶栏用户菜单里。主导航已经没有这一项。 */
export async function openSettings(page: Page) {
  await page.getByTestId('user-menu').click();
  await page.getByTestId('user-menu-settings').click();
}

/** 读书页打开 PPT 后，ppt_daily 在顶栏 shell-quota。文案是 QuotaBadge：`${QUOTA_LABEL.ppt_daily} 今日剩余 n/m`。 */
export function pptDailyBadge(page: Page): Locator {
  return page.getByTestId('shell-quota').locator('[data-quota="ppt_daily"]');
}

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
export async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/**
 * 清单在匹配页。点简历匹配度，等备战清单标题出现。
 * timeout 默认 20_000，等于未传 timeout 的拷贝在 playwright.local-prep 下 toBeVisible() 的 expect.timeout。
 * returnToAnalysis 为真时再点岗位拆解回到 /prep（persistent、questions-retry、resume-delete）。
 */
export async function waitForMatchChecklist(
  page: Page,
  timeout = 20_000,
  returnToAnalysis = false,
) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
  if (!returnToAnalysis) return;
  await page.getByTestId('tab-analysis').click();
  await expect(page).toHaveURL(/\/prep$/);
}
