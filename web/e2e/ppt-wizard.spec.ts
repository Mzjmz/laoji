/**
 * T48-05：PPT 向导护栏。浏览器 MSW，只在 Chromium 上跑。
 * 登录用 e2e/helpers/login.ts。读书页选择器与 ppt-done 相同（主导航、getByRole）。
 * 不改大纲标题，不选完模板再下载，不断言 ppt.failed，不重复 ppt.spec 的生成主路径。
 * 页序用已有的「上移」「下移」。整页刷新会重载页面里的 mock，顺序保持走客户端路由。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';
import { pptDailyBadge } from './helpers/shell';

const PAGES_RANGE = COPY['ppt.pages_range'];
const STALE = COPY['ppt.stale'];
const EXHAUSTED = COPY['quota.exhausted'].replace('{功能}', QUOTA_LABEL.ppt_daily);

test.use({ viewport: { width: 1440, height: 900 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function panel(page: Page) {
  return page.getByTestId('ppt-panel');
}

function nav(page: Page) {
  return page.getByRole('navigation', { name: '主导航' });
}

function watchGenerate(page: Page) {
  const hits: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    try {
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/generate')) hits.push(path);
    } catch {
      /* 非 HTTP URL 忽略 */
    }
  });
  return hits;
}

async function armPpt(page: Page, mode: 'complete') {
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': mode });
  await page.evaluate((next) => {
    const ppt = (window as Window & { __laojiMockPpt?: { e2e: string | null } }).__laojiMockPpt;
    if (!ppt) throw new Error('ppt mock missing');
    ppt.e2e = next;
  }, mode);
}

async function openReading(page: Page, book = '虚构书稿') {
  await nav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  const named = page.getByRole('button', { name: '新建读书会话', exact: true });
  if (await named.isVisible()) await named.click();
  else await page.getByRole('button', { name: '+ 新建读书会话' }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByRole('textbox', { name: '书名' }).fill(book);
  await dialog.getByRole('button', { name: '创建' }).click();
  const make = page.getByRole('button', { name: '制作 PPT' });
  await expect(make).toBeEnabled();
  await make.click();
  const root = panel(page);
  await expect(root).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
  await expect(root).toHaveAttribute('data-step', '1');
  return root;
}

async function confirmScope(root: Locator) {
  await root.getByRole('button', { name: '确认范围' }).click();
  await expect(root.getByText('已确认', { exact: true })).toBeVisible();
}

async function toOutline(root: Locator) {
  await root.getByRole('button', { name: '下一步：生成大纲' }).click();
  await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeVisible();
  await expect(root).toHaveAttribute('data-step', '2');
}

async function toTemplate(root: Locator) {
  await root.getByRole('button', { name: '下一步：选模板' }).click();
  await expect(root.getByRole('radiogroup', { name: '模板' })).toBeVisible();
  await expect(root).toHaveAttribute('data-step', '3');
}

async function toGenerate(root: Locator) {
  await root.getByRole('button', { name: '下一步：生成' }).click();
  await expect(root).toHaveAttribute('data-step', '4');
}

async function outlineTitles(root: Locator) {
  return root
    .getByRole('textbox', { name: /第\d+页标题/ })
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value));
}

async function expectPagesBlocked(root: Locator) {
  await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeDisabled();
  const cell = root.locator('[data-cell="S21"]');
  await expect(cell).toBeVisible();
  const alert = cell.getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.pages_range');
  await expect(alert).toHaveText(PAGES_RANGE);
}

test('AC-12-1 点制作 PPT 出现范围确认卡片，面板停在第 1 步', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  const root = await openReading(page);
  await expect(root.getByRole('button', { name: '1 范围' })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await expect(root.getByRole('button', { name: '2 大纲' })).not.toHaveAttribute('aria-current');
  const chatCard = page.locator('[data-page="P13"]').getByTestId('scope-card');
  await expect(chatCard).toContainText('范围确认卡片');
  await expect(chatCard).toContainText('虚构书稿');
  await expect(root.getByRole('region', { name: '范围确认卡片' })).toBeVisible();
  await expect(root.getByRole('button', { name: '下一步：生成大纲' })).toBeDisabled();
  await expect(root.getByRole('textbox', { name: '第1页标题' })).toHaveCount(0);
});

test('AC-12-2 大纲上移下移后离开读书页再回来，顺序保持', async ({ page }) => {
  test.setTimeout(90_000);
  const book = '顺序手记';
  await loginOnboarded(page);
  const root = await openReading(page, book);
  await root.getByRole('spinbutton', { name: '页数' }).fill('3');
  await root.getByRole('button', { name: '第1章' }).click();
  await confirmScope(root);
  await toOutline(root);
  await expect(await outlineTitles(root)).toEqual(['第1页', '第2页', '第3页']);
  await root.getByRole('button', { name: '下移第1页' }).click();
  await expect(await outlineTitles(root)).toEqual(['第2页', '第1页', '第3页']);
  await root.getByRole('button', { name: '1 范围' }).click();
  await expect(root).toHaveAttribute('data-step', '1');
  await root.getByRole('button', { name: '2 大纲' }).click();
  await expect(await outlineTitles(root)).toEqual(['第2页', '第1页', '第3页']);

  await nav(page).getByRole('link', { name: '知识库', exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge/);
  await nav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  await page.getByRole('button', { name: book, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: `《${book}》` })).toBeVisible();
  await page.getByRole('button', { name: '制作 PPT' }).click();
  const again = panel(page);
  await expect(again).toHaveAttribute('data-step', '2');
  await expect(await outlineTitles(again)).toEqual(['第2页', '第1页', '第3页']);
});

test('AC-12-3 回到范围后章节、用途、页数和大纲都还在', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  const root = await openReading(page);
  await root.getByRole('button', { name: '第1章' }).click();
  await root.getByRole('button', { name: '第3章' }).click();
  await root.getByRole('radio', { name: '面试准备' }).check();
  await root.getByRole('spinbutton', { name: '页数' }).fill('8');
  await confirmScope(root);
  await toOutline(root);
  await root.getByRole('button', { name: '1 范围' }).click();
  await expect(root).toHaveAttribute('data-step', '1');
  await expect(root.getByRole('button', { name: '第1章' })).toHaveAttribute('aria-pressed', 'true');
  await expect(root.getByRole('button', { name: '第3章' })).toHaveAttribute('aria-pressed', 'true');
  await expect(root.getByRole('button', { name: '第2章' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(root.getByRole('radio', { name: '面试准备' })).toBeChecked();
  await expect(root.getByRole('spinbutton', { name: '页数' })).toHaveValue('8');
  const card = root.getByRole('region', { name: '范围确认卡片' });
  await expect(card).toContainText('第1章');
  await expect(card).toContainText('第3章');
  await expect(card).toContainText('8 页');
  await expect(card).toContainText('面试准备');
  await root.getByRole('button', { name: '2 大纲' }).click();
  await expect(root).toHaveAttribute('data-step', '2');
  await expect(root.getByRole('list', { name: '页级大纲' }).getByRole('listitem')).toHaveCount(8);
  await expect(root.getByRole('textbox', { name: '第1页标题' })).toHaveValue('第1页');
});

test('AC-12-4 大纲 2 页与 31 页时下一步置灰并提示 S21', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  const root = await openReading(page);
  await root.getByRole('spinbutton', { name: '页数' }).fill('3');
  await root.getByRole('button', { name: '第1章' }).click();
  await confirmScope(root);
  await toOutline(root);
  const pages = root.getByRole('list', { name: '页级大纲' }).getByRole('listitem');
  await expect(pages).toHaveCount(3);
  await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeEnabled();
  await expect(root.locator('[data-cell="S21"]')).toHaveCount(0);
  await root.getByRole('button', { name: '删除第3页' }).click();
  await expect(pages).toHaveCount(2);
  await expectPagesBlocked(root);
  for (let i = 0; i < 28; i += 1) await root.getByRole('button', { name: '添加页' }).click();
  await expect(pages).toHaveCount(30);
  await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeEnabled();
  await expect(root.locator('[data-cell="S21"]')).toHaveCount(0);
  await root.getByRole('button', { name: '添加页' }).click();
  await expect(pages).toHaveCount(31);
  await expectPagesBlocked(root);
});

test('AC-12-7 当天已生成 3 次时生成按钮置灰并提示 quota.exhausted', async ({ page }) => {
  test.setTimeout(90_000);
  const generates = watchGenerate(page);
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': 'quota' });
  await loginOnboarded(page);
  const root = await openReading(page);
  await expect(pptDailyBadge(page)).toHaveText(`${QUOTA_LABEL.ppt_daily} 今日剩余 0/3`);
  await root.getByRole('button', { name: '第1章' }).click();
  await confirmScope(root);
  await toOutline(root);
  await toTemplate(root);
  await toGenerate(root);
  const button = root.getByRole('button', { name: '生成', exact: true });
  await expect(button).toBeDisabled();
  const alert = root.getByRole('region', { name: '生成 PPT' }).getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'quota.exhausted');
  await expect(alert).toHaveText(EXHAUSTED);
  expect(generates).toEqual([]);
});

test('AC-12-8 生成后改第 1 步，第 2–4 步标 S22', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  const root = await openReading(page);
  await root.getByRole('button', { name: '第1章' }).click();
  await confirmScope(root);
  await toOutline(root);
  await toTemplate(root);
  await expect(root.getByRole('radio', { name: '糖果紫' })).toBeChecked();
  await toGenerate(root);
  await armPpt(page, 'complete');
  await root.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByRole('region', { name: 'PPT 已生成' })).toBeVisible();
  await root.getByRole('button', { name: '1 范围' }).click();
  await expect(root).toHaveAttribute('data-step', '1');
  await root.getByRole('radio', { name: '读书笔记' }).check();
  const bar = root.getByTestId('ppt-step-bar');
  for (const step of ['2', '3', '4']) {
    const item = bar.locator(`[data-step="${step}"]`);
    await expect(item).toHaveAttribute('data-cell', 'S22');
    await expect(item).toHaveAttribute('data-copy-key', 'ppt.stale');
  }
  await expect(bar.locator('[data-step="1"]')).not.toHaveAttribute('data-cell');
  const alert = root.getByRole('alert').filter({ hasText: STALE });
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.stale');
  await expect(alert).toHaveText(STALE);
  await root.getByRole('button', { name: '2 大纲' }).click();
  await expect(root.getByRole('textbox', { name: '第1页标题' })).toHaveValue('第1页');
  await expect(bar.locator('[data-step="2"]')).toHaveAttribute('data-cell', 'S22');
});

test('AC-12-11 模板有糖果紫（默认）、水墨雅致、清爽蓝', async ({ page }) => {
  test.setTimeout(90_000);
  const generates = watchGenerate(page);
  await loginOnboarded(page);
  const root = await openReading(page);
  await root.getByRole('button', { name: '第1章' }).click();
  await confirmScope(root);
  await toOutline(root);
  await toTemplate(root);
  const group = root.getByRole('radiogroup', { name: '模板' });
  await expect(group.getByRole('radio')).toHaveCount(3);
  const candy = group.getByRole('radio', { name: '糖果紫' });
  const ink = group.getByRole('radio', { name: '水墨雅致' });
  const blue = group.getByRole('radio', { name: '清爽蓝' });
  await expect(candy).toBeChecked();
  await expect(ink).not.toBeChecked();
  await expect(blue).not.toBeChecked();
  await ink.locator('xpath=..').click();
  await expect(ink).toBeChecked();
  await expect(candy).not.toBeChecked();
  await expect(blue).not.toBeChecked();
  await blue.locator('xpath=..').click();
  await expect(blue).toBeChecked();
  await expect(candy).not.toBeChecked();
  await expect(ink).not.toBeChecked();
  await expect(root).toHaveAttribute('data-step', '3');
  await expect(root.getByRole('button', { name: '生成', exact: true })).toHaveCount(0);
  expect(generates).toEqual([]);
});
