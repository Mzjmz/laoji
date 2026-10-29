/**
 * T41-05：空间改名、软删空间；分类改名、重名、删除并迁移条目。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。
 * 选择器用 getByRole / getByLabel，避免和 T41-09 的知识库组件抢 testid。
 * 不重复 smoke 里的新建空间、新建分类和拖拽排序。
 */
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

const SEEDED_SPACE = '数据开发';
const SOURCE = '数据建模';
const TARGET = 'OLAP（ClickHouse）';
const ENTRY = '星型模型和雪花模型的区别';
const RENAMED = '调度';
const SPACE_NEXT = '数仓练习';
/** #594 定稿。输入框下方的 ErrorText。 */
const NAME_EXISTS = '分类名已存在，换一个吧';

type Case = (args: { page: Page }) => Promise<void>;
/** Playwright 的预期失败是 test.fail；调用形如仓库要求的 it.fails(标题, 用例)。 */
const it = Object.assign(test, {
  fails(title: string, body: Case) {
    test.fail(title, body);
  },
});

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function apiPath(response: Response, method: string, pattern: RegExp) {
  return response.request().method() === method && pattern.test(new URL(response.url()).pathname);
}

function categoryWrite(page: Page, method: 'PATCH' | 'DELETE') {
  return page.waitForResponse((response) =>
    apiPath(response, method, /\/api\/v1\/categories\/[^/]+$/),
  );
}

function spaceDelete(page: Page) {
  return page.waitForResponse((response) =>
    apiPath(response, 'DELETE', /\/api\/v1\/spaces\/[^/]+$/),
  );
}

async function expectAlertBelow(input: Locator, alert: Locator) {
  const inputBox = await input.boundingBox();
  const alertBox = await alert.boundingBox();
  if (!inputBox || !alertBox) throw new Error('输入框或提示没有布局');
  expect(alertBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height - 4);
  const follows = await input.evaluate((el) => {
    const form = el.closest('form');
    const err = form?.querySelector('[data-copy-key="category.name_exists"]');
    if (!err) return false;
    return (el.compareDocumentPosition(err) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  expect(follows).toBe(true);
}

it.fails('空间改名后列表和标题换成新名字，刷新仍在', async ({ page }) => {
  // DEFECT: P04 没有空间改名入口。分类行有「重命名 {名}」，空间栏只有「新建空间」和
  // 「删除 {空间名}」。updateSpace（PATCH /spaces/{id}）在接口和浏览器 mock 里都有，
  // 页面不调用。下面按分类改名的同一套可访问名称写期望，不改业务 src，不加文案。
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED_SPACE })).toBeVisible();
  // 缺这个按钮时要尽快断言失败。click 会拖到整段超时，test.fail 不把超时算作预期失败。
  const rename = page.getByRole('button', { name: `重命名 ${SEEDED_SPACE}` });
  await expect(rename).toBeVisible({ timeout: 3_000 });
  await rename.click();
  const input = page.getByRole('textbox', { name: '空间名' });
  await input.fill(SPACE_NEXT);
  const pending = page.waitForResponse((response) =>
    apiPath(response, 'PATCH', /\/api\/v1\/spaces\/[^/]+$/),
  );
  await page.getByRole('button', { name: '保存' }).click();
  const saved = await pending;
  expect(saved.ok()).toBe(true);
  expect(saved.request().postDataJSON()).toMatchObject({ name: SPACE_NEXT });
  await expect(page.getByRole('link', { name: SPACE_NEXT })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(SPACE_NEXT);
  await expect(page.getByRole('link', { name: SEEDED_SPACE })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('link', { name: SPACE_NEXT })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(SPACE_NEXT);
});

it('软删空间后列表不再显示该空间，刷新仍不在', async ({ page }) => {
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED_SPACE })).toBeVisible();
  await page.getByRole('button', { name: `删除 ${SEEDED_SPACE}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`删除空间「${SEEDED_SPACE}」`);
  const confirm = dialog.getByRole('button', { name: '删除', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: '空间名' }).fill(SEEDED_SPACE);
  await expect(confirm).toBeEnabled();
  const pending = spaceDelete(page);
  await confirm.click();
  const removed = await pending;
  expect(removed.status()).toBe(204);
  expect(removed.request().postDataJSON()).toMatchObject({ confirm_name: SEEDED_SPACE });
  await expect(page.getByRole('link', { name: SEEDED_SPACE })).toHaveCount(0);
  await expect(page.getByText('还没有空间，先建一个吧')).toBeVisible();
  await page.reload();
  await expect(page.getByText('还没有空间，先建一个吧')).toBeVisible();
  await expect(page.getByRole('link', { name: SEEDED_SPACE })).toHaveCount(0);
});

it('分类改名成功；重名在输入框下方显示 category.name_exists', async ({ page }) => {
  expect(COPY['category.name_exists']).toBe(NAME_EXISTS);
  await loginOnboarded(page);
  await page.getByRole('button', { name: `重命名 ${TARGET}` }).click();
  const input = page.getByRole('textbox', { name: '分类新名称' });
  await input.fill(SOURCE);
  const rejected = categoryWrite(page, 'PATCH');
  await page.getByRole('button', { name: '保存' }).click();
  const conflict = await rejected;
  expect(conflict.status()).toBe(409);
  const alert = page.getByRole('alert').filter({ hasText: NAME_EXISTS });
  await expect(alert).toHaveCount(1);
  await expect(alert).toHaveAttribute('data-copy-key', 'category.name_exists');
  await expectAlertBelow(input, alert);

  await input.fill(RENAMED);
  const accepted = categoryWrite(page, 'PATCH');
  await page.getByRole('button', { name: '保存' }).click();
  const saved = await accepted;
  expect(saved.ok()).toBe(true);
  expect(saved.request().postDataJSON()).toMatchObject({ name: RENAMED });
  await expect(page.getByRole('link', { name: RENAMED })).toBeVisible();
  await expect(page.getByRole('link', { name: TARGET })).toHaveCount(0);
  await expect(page.getByRole('link', { name: SOURCE })).toHaveCount(1);
  await page.reload();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByRole('link', { name: RENAMED })).toBeVisible();
  await expect(page.getByRole('link', { name: TARGET })).toHaveCount(0);
});

it('删除分类并迁移条目后，条目归到目标分类，刷新仍在', async ({ page }) => {
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: ENTRY })).toBeVisible();
  await page.getByRole('button', { name: `删除 ${SOURCE}` }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText(`确定删除分类「${SOURCE}」？`);
  const blocked = categoryWrite(page, 'DELETE');
  await ask.getByRole('button', { name: '删除', exact: true }).click();
  expect((await blocked).status()).toBe(409);

  const dialog = page.getByRole('dialog', { name: `删除分类「${SOURCE}」` });
  await dialog.getByRole('radio', { name: '移到其他分类' }).check();
  const target = dialog.getByRole('combobox', { name: '目标分类' });
  await target.selectOption({ label: TARGET });
  const targetId = await target.inputValue();
  const pending = categoryWrite(page, 'DELETE');
  await dialog.getByRole('button', { name: '确认删除' }).click();
  const removed = await pending;
  expect(removed.ok()).toBe(true);
  expect(removed.request().postDataJSON()).toMatchObject({
    mode: 'move',
    target_category_id: targetId,
  });

  await expect(page.getByRole('link', { name: SOURCE })).toHaveCount(0);
  await page.getByRole('link', { name: TARGET }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(TARGET);
  await expect(page.getByRole('link', { name: ENTRY })).toBeVisible();
  await expect(page.getByRole('link', { name: TARGET })).toContainText('1');
  await page.reload();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByRole('link', { name: SOURCE })).toHaveCount(0);
  await expect(page.getByRole('link', { name: ENTRY })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(TARGET);
});
