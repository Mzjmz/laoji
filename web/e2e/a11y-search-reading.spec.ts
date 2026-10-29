/**
 * T42-11：/knowledge/search 与 /reading 的无障碍。
 * 搜索框有名称；结果数变化放在 aria-live；筛选可键盘操作。
 * /reading 的步骤条有 aria-current，页数输入有 label，模板是 radiogroup。
 * 选择器用 getByRole / getByLabel。不改可见文字。只在 Chromium 上跑。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

test.use({ viewport: { width: 1440, height: 900 } });
test.skip(({ browserName }) => browserName !== 'chromium', '检索和读书无障碍只在 Chromium 上跑');

function countLive(page: Page) {
  return page.locator('[data-page="P07"] [aria-live="polite"]');
}

test('搜索框有名称，结果数变化走 aria-live，筛选可用键盘操作', async ({ page }) => {
  await loginOnboarded(page);
  await page.getByRole('link', { name: '搜索' }).click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();

  const box = page.getByRole('textbox', { name: '搜索' });
  await expect(box).toBeVisible();
  const labelText = await box.evaluate((el) => {
    const labels = (el as HTMLInputElement).labels;
    return labels && labels.length > 0 ? (labels[0]?.textContent ?? '').trim() : '';
  });
  expect(labelText).toBe('搜索');

  const live = countLive(page);
  await expect(live).toHaveCount(1);
  await expect(live).toHaveAttribute('aria-atomic', 'true');
  await expect(live).toHaveText('');

  await box.fill('星型');
  await page.getByRole('button', { name: '搜索' }).click();
  await expect(live).toHaveText('共 1 条 · 混合检索');
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 混合检索');

  await box.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '最近更新' })).toBeFocused();

  const junior = page.getByRole('button', { name: '初级' });
  await junior.focus();
  await page.keyboard.press('Space');
  await expect(junior).toHaveAttribute('aria-pressed', 'true');
  await expect(live).toHaveText('共 0 条 · 混合检索');
  await expect(page.getByTestId('search-summary')).toHaveCount(0);

  await page.keyboard.press('ArrowRight');
  const mid = page.getByRole('button', { name: '中级' });
  await expect(mid).toBeFocused();
  await expect(junior).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await expect(mid).toHaveAttribute('aria-pressed', 'true');
  await expect(junior).toHaveAttribute('aria-pressed', 'false');
  await expect(live).toHaveText('共 1 条 · 混合检索');

  const relevance = page.getByRole('button', { name: '相关度' });
  await relevance.focus();
  await page.keyboard.press('ArrowRight');
  const updated = page.getByRole('button', { name: '最近更新' });
  await expect(updated).toBeFocused();
  await expect(updated).toHaveAttribute('aria-pressed', 'true');
  await expect(relevance).toHaveAttribute('aria-pressed', 'false');
});

function panel(page: Page) {
  return page.getByRole('region', { name: '制作 PPT' });
}

test('读书步骤条标出当前步，页数输入有 label，模板是 radiogroup', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '读书' })
    .click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();

  const named = page.getByRole('button', { name: '新建读书会话', exact: true });
  if (await named.isVisible()) await named.click();
  else await page.getByRole('button', { name: '+ 新建读书会话' }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByLabel('书名').fill('虚构书稿');
  await dialog.getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('button', { name: '制作 PPT' })).toBeEnabled();
  await page.getByRole('button', { name: '制作 PPT' }).click();

  const root = panel(page);
  await expect(root).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
  const step1 = root.getByRole('button', { name: '1 范围' });
  await expect(step1).toHaveAttribute('aria-current', 'step');
  await expect(root.getByRole('button', { name: '2 大纲' })).not.toHaveAttribute('aria-current');

  const pages = root.getByRole('spinbutton', { name: '页数' });
  await expect(pages).toBeVisible();
  const pageLabel = await pages.evaluate((el) => {
    const labels = (el as HTMLInputElement).labels;
    return labels && labels.length > 0 ? (labels[0]?.textContent ?? '') : '';
  });
  expect(pageLabel).toContain('页数');

  await root.getByRole('button', { name: '第1章' }).click();
  await root.getByRole('button', { name: '确认范围' }).click();
  await root.getByRole('button', { name: '下一步：生成大纲' }).click();
  await root.getByRole('button', { name: '下一步：选模板' }).click();
  await expect(root.getByRole('button', { name: '3 模板' })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await expect(step1).not.toHaveAttribute('aria-current');

  const templates = root.getByRole('radiogroup', { name: '模板' });
  await expect(templates).toBeVisible();
  const candy = templates.getByRole('radio', { name: '糖果紫' });
  await expect(candy).toBeChecked();
  await candy.evaluate((el) => (el as HTMLInputElement).focus());
  await expect(candy).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(templates.getByRole('radio', { name: '水墨雅致' })).toBeChecked();
});
