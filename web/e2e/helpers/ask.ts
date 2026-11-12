import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 打开知识库问老己。
 * 低于 1600 时 narrow-ask 可见：点栏内按钮（不用可访问名，A11Y-06 可能改按钮名），
 * 等到 aria-expanded="true"，返回栏内 P08。
 * 否则返回右栏 aside 里的 P08。
 */
export async function openAskPanel(page: Page): Promise<Locator> {
  const narrow = page.getByTestId('narrow-ask');
  if (await narrow.isVisible()) {
    const button = page.getByTestId('narrow-ask').locator(':scope > button');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    return narrow.locator('[data-page="P08"]');
  }
  return page.locator('aside').locator('[data-page="P08"]');
}
