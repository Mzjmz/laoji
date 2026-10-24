/**
 * C12 冒烟：登录 → 引导 → 新建空间/分类 → 新条目 → 刷新仍在。
 * 浏览器 MSW（见 playwright.config.ts）。基线做不到的 AC 用 it.fails。
 */
import { expect, test, type Page, type Response } from '@playwright/test';

const OTP = '123456';
const DW_CATEGORIES = [
  '建模理论',
  '分层设计',
  '维度建模',
  '指标体系',
  '数据治理',
  'OLAP（ClickHouse）',
  '项目经验',
];

type Case = (args: { page: Page }) => Promise<void>;
/** Playwright 的预期失败是 test.fail；调用形如仓库要求的 it.fails(标题, 用例)。 */
const it = Object.assign(test, {
  fails(title: string, body: Case) {
    test.fail(title, body);
  },
});

async function sendCode(page: Page, email: string) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill(email);
  const send = dialog.getByTestId('send-code');
  await expect(send).toHaveText('获取验证码');
  await send.click();
  await expect(send).toHaveText(/\d+s 后重发/);
  await expect(send).toBeDisabled();
  return dialog;
}

async function verify(page: Page, email: string): Promise<Response> {
  const dialog = await sendCode(page, email);
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/auth/verify') && r.request().method() === 'POST',
  );
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  return pending;
}

const categoryNames = (page: Page) => page.getByTestId('category-item').locator('span.break-words');

async function finishOnboarding(page: Page) {
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  await page.getByRole('checkbox', { name: /数据仓库/ }).click();
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/me/onboarding') && r.request().method() === 'POST',
  );
  await page.getByTestId('onboarding-confirm').click();
  const res = await pending;
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  return res;
}

test('AC-01-3 白名单内邮箱且已勾选协议，获取验证码后按钮进入 60 秒倒计时', async ({ page }) => {
  await sendCode(page, 'new@example.com');
});

test('AC-01-7 新用户验证通过后建立会话并进入引导', async ({ page }) => {
  const res = await verify(page, 'new@example.com');
  expect(res.ok()).toBe(true);
  const req = res.request().postDataJSON() as { agreed_terms_version?: string };
  expect(req.agreed_terms_version).toBe('v1');
  const body = (await res.json()) as { is_new_user: boolean; onboarded: boolean };
  expect(body).toMatchObject({ is_new_user: true, onboarded: false });
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
});

it.fails('AC-01-8 老用户验证通过进入 P04，刷新后 30 天内免登录', async ({ page }) => {
  const res = await verify(page, 'old@example.com');
  const body = (await res.json()) as { is_new_user: boolean; onboarded: boolean };
  expect(body).toMatchObject({ is_new_user: false, onboarded: true });
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);
});

it.fails('AC-03-1 只选数据仓库后生成该空间、7 个分类和读书空间，进入 P04', async ({ page }) => {
  await verify(page, 'new@example.com');
  const res = await finishOnboarding(page);
  const spaces = (await res.json()) as { name: string; type: string }[];
  expect(new Set(spaces.map((s) => s.name))).toEqual(new Set(['数据仓库', '读书']));
  await expect(page.getByTestId('space-item').filter({ hasText: '数据仓库' })).toBeVisible();
  await expect(page.getByTestId('space-item').filter({ hasText: '读书' })).toBeVisible();
  await page.getByTestId('space-item').filter({ hasText: '数据仓库' }).click();
  await expect(categoryNames(page)).toHaveText(DW_CATEGORIES);
});

test('冒烟：引导后新建空间、分类并录入条目', async ({ page }) => {
  await verify(page, 'new@example.com');
  await finishOnboarding(page);
  await page.getByTestId('nav-create-space').click();
  await page.getByTestId('space-name').fill('冒烟空间');
  await page.getByTestId('create-space-submit').click();
  await expect(page.locator('[data-page="P04"] h1')).toContainText('冒烟空间');
  await page.getByTestId('new-category').click();
  await page.getByTestId('new-category-name').fill('冒烟分类');
  await page.getByTestId('new-category-submit').click();
  await expect(page.getByTestId('category-item').filter({ hasText: '冒烟分类' })).toBeVisible();
  await page.getByTestId('open-drawer').click();
  await page.getByTestId('drawer-title').fill('冒烟条目');
  await page.getByTestId('drawer-text').fill('冒烟正文');
  await page.getByTestId('direct-save').click();
  await expect(page.getByTestId('entry-card').filter({ hasText: '冒烟条目' })).toBeVisible();
});

it.fails('AC-04-5 拖拽分类排序后刷新，顺序保持', async ({ page }) => {
  await verify(page, 'old@example.com');
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  const names = categoryNames(page);
  await expect(names).toHaveCount(2);
  const before = await names.allTextContents();
  const rows = page.getByTestId('category-row');
  await rows.nth(0).dragTo(rows.nth(1));
  await expect(names).toHaveText([before[1]!, before[0]!]);
  await page.reload();
  await expect(page).toHaveURL(/\/knowledge/, { timeout: 8_000 });
  await expect(categoryNames(page)).toHaveText([before[1]!, before[0]!]);
});

test('AC-05-4 未保存离开弹出「还有未保存的修改」，刷新后草稿可恢复且不增加版本', async ({
  page,
}) => {
  const patches: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes('/api/v1/entries/')) patches.push(r.url());
  });
  await verify(page, 'old@example.com');
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await page.getByRole('link', { name: '星型模型和雪花模型的区别' }).click();
  await expect(page.getByTestId('detail-title')).toHaveText('星型模型和雪花模型的区别');
  await page.getByTestId('edit').click();
  const editUrl = page.url();
  await page.getByTestId('title').fill('冒烟未保存标题');
  await page.getByTestId('cancel').click();
  await expect(page.getByRole('dialog', { name: '还有未保存的修改' })).toBeVisible();
  await page.getByTestId('leave-confirm').click();
  await expect(page.getByTestId('detail-title')).toHaveText('星型模型和雪花模型的区别');
  expect(patches).toEqual([]);
  await page.reload();
  await expect
    .poll(async () => {
      if (await page.getByTestId('email-login').isVisible()) return 'login';
      if (await page.locator('[data-page="P05-detail"]').isVisible()) return 'detail';
      return '';
    })
    .not.toBe('');
  if (await page.getByTestId('email-login').isVisible()) {
    await verify(page, 'old@example.com');
    await expect(page.locator('[data-page="P04"]')).toBeVisible();
    await page.getByRole('link', { name: '星型模型和雪花模型的区别' }).click();
  }
  await page.getByTestId('edit').click();
  expect(page.url()).toBe(editUrl);
  await expect(page.getByTestId('draft-restore')).toBeVisible();
  await page.getByRole('button', { name: '恢复草稿' }).click();
  await expect(page.getByTestId('title')).toHaveValue('冒烟未保存标题');
  expect(patches).toEqual([]);
});
