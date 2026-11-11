/**
 * T41-11：/prep、/prep/match、/prep/questions 的无障碍。
 * JD 输入框有 label；题目展开按钮有 aria-expanded，键盘可展开；
 * 备战清单是原生 checkbox，键盘可勾选。不改 /prep/states。
 * 登录复用 e2e/helpers/login.ts。押题开关用已有的 x-mock-feature: questions。
 * 只在 Chromium 上跑。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

/** 居中对话框在 720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

test.skip(({ browserName }) => browserName !== 'chromium', '岗位准备无障碍只在 Chromium 上跑');

/** 浏览器 mock 见到 x-mock-feature: questions 才打开押题并落题。 */
async function enableQuestions(page: Page) {
  await page.addInitScript(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const req = new Request(input, init);
      const headers = new Headers(req.headers);
      headers.set('x-mock-feature', 'questions');
      return orig(new Request(req, { headers }));
    };
  });
}

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现。 */
async function waitForMatchChecklist(page: Page, timeout: number) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
}

test('JD 有 label，键盘可展开题目并勾选清单', async ({ page }) => {
  test.setTimeout(90_000);
  await enableQuestions(page);
  await loginOnboarded(page);

  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();

  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  const jd = dialog.getByLabel('JD');
  await expect(jd).toBeVisible();
  const labelText = await jd.evaluate((el) => {
    const labels = (el as HTMLTextAreaElement).labels;
    return labels && labels.length > 0 ? (labels[0]?.textContent ?? '') : '';
  });
  expect(labelText).toContain('JD');
  await dialog.getByRole('textbox', { name: '岗位名' }).fill('数据开发');
  await jd.fill(JD);
  await dialog.getByRole('button', { name: '保存并解析' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: '岗位解析' })).toBeVisible();

  await page.getByRole('button', { name: '生成' }).click();
  await expect(page.getByRole('heading', { name: '岗位拆解' })).toBeVisible({ timeout: 30_000 });
  await waitForMatchChecklist(page, 30_000);

  await page.getByRole('link', { name: /面试押题/ }).click();
  await expect(page).toHaveURL(/\/prep\/questions$/);
  await expect(page.getByRole('heading', { name: '面试押题' })).toBeVisible();
  await page.getByRole('button', { name: '生成' }).click();

  const toggle = page.getByRole('button', { name: /^(展开|收起)$/ });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('考察点', { exact: true })).toBeVisible();
  const panelId = await toggle.getAttribute('aria-controls');
  expect(panelId).toBeTruthy();
  await expect(page.locator(`[id="${panelId}"]`)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('考察点', { exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  const box = page.getByRole('checkbox', { name: '补一条 Hive 分区笔记' });
  await expect(box).toBeVisible();
  const native = await box.evaluate(
    (el) => el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox',
  );
  expect(native).toBe(true);
  await box.focus();
  await page.keyboard.press('Space');
  await expect(box).toBeChecked();
});
