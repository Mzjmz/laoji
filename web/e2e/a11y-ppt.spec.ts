/**
 * T43-10：PPT 面板与完成页无障碍。
 * axe 只扫 ppt-panel，serious / critical 为 0。
 * 模板是 radiogroup，方向键可选；大纲编辑项有 label，增删按钮有名称；
 * 生成进度 aria-live=polite；下载按钮名称含 .pptx。不改可见文字。
 * 只在 Chromium 上跑。
 */
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

test.use({ viewport: { width: 1440, height: 900 } });

test.skip(({ browserName }) => browserName !== 'chromium', 'PPT 无障碍只在 Chromium 上跑');

function panel(page: Page) {
  return page.getByTestId('ppt-panel');
}

async function serious(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).include('[data-testid="ppt-panel"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) =>
      v.nodes.slice(0, 4).map((n) => {
        const target = n.target
          .map((t) => (typeof t === 'string' ? t : JSON.stringify(t)))
          .join(' ');
        const line = (n.failureSummary ?? '').split('\n')[0] ?? '';
        return `${v.id} ${v.impact} ${target} ${line}`.replace(/\s+/g, ' ').slice(0, 240);
      }),
    );
}

async function expectClean(page: Page, where: string) {
  const hits = await serious(page);
  expect(hits, `${where}\n${hits.join('\n')}`).toEqual([]);
}

async function labelText(page: Page, name: string): Promise<string> {
  return panel(page)
    .getByRole('textbox', { name })
    .evaluate((el) => {
      const labels = (el as HTMLInputElement).labels;
      return labels && labels.length > 0 ? (labels[0]?.textContent ?? '') : '';
    });
}

async function openReading(page: Page) {
  await page.getByRole('link', { name: '读书' }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  const named = page.getByRole('button', { name: '新建读书会话', exact: true });
  if (await named.isVisible()) await named.click();
  else await page.getByRole('button', { name: '+ 新建读书会话' }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByLabel('书名').fill('虚构书稿');
  await dialog.getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('button', { name: '制作 PPT' })).toBeEnabled();
  await page.getByRole('button', { name: '制作 PPT' }).click();
  await expect(panel(page)).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
  await expect(panel(page)).toHaveAttribute('data-step', '1');
}

async function armComplete(page: Page) {
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': 'complete' });
  await page.evaluate(() => {
    const ppt = (window as Window & { __laojiMockPpt?: { e2e: string | null } }).__laojiMockPpt;
    if (!ppt) throw new Error('ppt mock missing');
    ppt.e2e = 'complete';
  });
}

test('面板四步与完成页没有严重问题，键盘能选模板', async ({ page }) => {
  test.setTimeout(180_000);
  await loginOnboarded(page);
  await openReading(page);
  const root = panel(page);

  const pages = root.getByRole('spinbutton', { name: '页数' });
  const pagesLabel = await pages.evaluate((el) => {
    const labels = (el as HTMLInputElement).labels;
    return labels && labels.length > 0 ? (labels[0]?.textContent ?? '') : '';
  });
  expect(pagesLabel).toContain('页数');
  await pages.fill('3');
  await root.getByRole('button', { name: '第1章' }).click();
  await expectClean(page, '范围');

  await root.getByRole('button', { name: '确认范围' }).click();
  await root.getByRole('button', { name: '下一步：生成大纲' }).click();
  await expect(root).toHaveAttribute('data-step', '2');
  await expect(root.getByRole('textbox', { name: '第1页标题' })).toBeVisible();
  expect(await labelText(page, '第1页标题')).toContain('标题');
  expect(await labelText(page, '第1页要点1')).toContain('要点');
  expect(await labelText(page, '第2页要点2')).toContain('要点');
  await expect(root.getByRole('button', { name: '添加页' })).toHaveAccessibleName('添加页');
  await expect(root.getByRole('button', { name: '删除第1页' })).toHaveAccessibleName('删除第1页');
  await expect(root.getByRole('button', { name: '删除第3页' })).toHaveAccessibleName('删除第3页');
  await expectClean(page, '大纲');

  await root.getByRole('button', { name: '下一步：选模板' }).click();
  await expect(root).toHaveAttribute('data-step', '3');
  const group = root.getByRole('radiogroup', { name: '模板' });
  const candy = group.getByRole('radio', { name: '糖果紫' });
  const ink = group.getByRole('radio', { name: '水墨雅致' });
  const blue = group.getByRole('radio', { name: '清爽蓝' });
  await expect(candy).toBeChecked();
  await candy.focus();
  await page.keyboard.press('ArrowRight');
  await expect(ink).toBeChecked();
  await expect(ink).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(blue).toBeChecked();
  await expect(candy).not.toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(candy).toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await expect(blue).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(ink).toBeChecked();
  await expect(ink).toBeFocused();
  await expectClean(page, '模板');

  await root.getByRole('button', { name: '下一步：生成' }).click();
  await expect(root).toHaveAttribute('data-step', '4');
  await root.getByRole('button', { name: '生成', exact: true }).click();
  const progress = root.getByRole('progressbar', { name: '生成中' });
  await expect(progress).toHaveAttribute('aria-live', 'polite');
  await expectClean(page, '生成中');

  await armComplete(page);
  const download = root.getByRole('button', { name: '下载 .pptx' });
  await expect(download).toBeVisible({ timeout: 20_000 });
  await expect(download).toHaveText('下载');
  await expect(download).toHaveAccessibleName('下载 .pptx');
  await expectClean(page, '完成页');
});
