import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 打开知识库问老己。
 * 先等到 narrow-ask 或右栏 aside P08 二者之一可见，再分支。
 * isVisible() 是即时快照、不等待，不能单独用来判断栏是否已挂载。
 * 低于 1600 时 narrow-ask 可见：点栏内按钮（不用可访问名，A11Y-06 可能改按钮名），
 * 等到 aria-expanded="true"，返回栏内 P08。
 * 否则返回右栏 aside 里的 P08。
 */
export async function openAskPanel(page: Page): Promise<Locator> {
  const narrow = page.getByTestId('narrow-ask');
  const aside = page.locator('aside').locator('[data-page="P08"]');
  await expect(narrow.or(aside)).toBeVisible();
  if (await narrow.isVisible()) {
    const button = narrow.locator(':scope > button');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    return narrow.locator('[data-page="P08"]');
  }
  return aside;
}
