/**
 * T43-07：/prep 简历上传、解析失败、删除后回到无简历。
 * 浏览器 MSW。不删岗位卡，不改已经填好的 JD。
 * 选择器跟 a11y-prep / prep-flow：操作用 getByRole，附录 F 用 data-copy-key。
 * 登录复用 e2e/helpers/login.ts。只在 Chromium 上跑。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const SELF = '做过离线数仓和指标口径治理';
const RESUME_NAME = 'cv.txt';
const SUCCESS_LINE = `${RESUME_NAME} · 已去除个人信息`;

test.skip(({ browserName }) => browserName !== 'chromium', '简历上传 e2e 只在 Chromium 上跑');

/** 只给 /api/v1 加请求头。字符串 URL 走 init，FormData 正文留在原来的 init 里。 */
function installFetch(page: Page, header: 'scenario' | 'upload-off') {
  return page.addInitScript((kind: 'scenario' | 'upload-off') => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (kind === 'upload-off') headers.set('x-mock-feature', 'resume-upload-off');
      else {
        const scenario = sessionStorage.getItem('e2e-mock-scenario');
        if (scenario) headers.set('x-mock-scenario', scenario);
      }
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    };
  }, header);
}

async function setScenario(page: Page, scenario: string | null) {
  await page.evaluate((next) => {
    if (next) sessionStorage.setItem('e2e-mock-scenario', next);
    else sessionStorage.removeItem('e2e-mock-scenario');
  }, scenario);
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
}

async function openNew(page: Page) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await expect(dialog.getByRole('textbox', { name: '岗位名' })).toBeVisible();
  return dialog;
}

/** 填一次岗位卡。之后不再改 JD。 */
async function fillCard(dialog: Locator, title: string) {
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  await dialog.getByRole('textbox', { name: '自述' }).fill(SELF);
}

async function uploadIn(dialog: Locator, file: { name: string; mimeType: string; buffer: Buffer }) {
  await dialog
    .getByRole('button', { name: /上传简历/ })
    .locator('input[type="file"]')
    .setInputFiles(file);
}

function copyLine(root: Page | Locator, key: string) {
  return root.locator(`[data-copy-key="${key}"]`);
}

test.describe('简历上传与删除', () => {
  test.beforeEach(async ({ page }) => {
    await installFetch(page, 'scenario');
    await loginOnboarded(page);
    await openPrep(page);
  });

  test('上传简历先显示解析中，完成后匹配页显示这份简历', async ({ page }) => {
    test.setTimeout(90_000);
    const dialog = await openNew(page);
    await fillCard(dialog, '数据开发');
    await setScenario(page, 'resume_then_ok');
    await uploadIn(dialog, {
      name: RESUME_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from('熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。'),
    });
    const pending = copyLine(dialog, 'prep.resume_pending');
    await expect(pending).toBeVisible();
    await expect(pending).toHaveText(COPY['prep.resume_pending']);
    await expect(dialog.getByText(SUCCESS_LINE)).toBeVisible();
    await setScenario(page, null);
    await expect(dialog.getByRole('textbox', { name: 'JD' })).toHaveValue(JD);
    await dialog.getByRole('button', { name: '保存并解析' }).click();
    await expect(dialog).toBeHidden();

    const cardPending = copyLine(page, 'prep.resume_pending');
    await expect(cardPending.first()).toBeVisible();
    await expect(page.getByRole('button', { name: '生成', exact: true })).toBeDisabled();
    await expect(cardPending).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: '删除岗位卡' })).toHaveCount(0);

    await page.getByRole('button', { name: '生成', exact: true }).click();
    await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('link', { name: '1c 简历匹配度' }).click();
    await expect(page).toHaveURL(/\/prep\/match$/);
    await expect(page.getByRole('heading', { name: '简历匹配度' }).first()).toBeVisible();
    await expect(page.getByText('86/100')).toBeVisible();
    await expect(page.getByText('熟悉 Hive SQL')).toBeVisible();
    await expect(copyLine(page, 'prep.match_no_resume')).toHaveCount(0);
    await expect(page.locator('[data-cell="J1"]')).toHaveCount(0);
  });

  test('损坏简历显示 prep.resume_parse_failed', async ({ page }) => {
    const dialog = await openNew(page);
    await setScenario(page, 'parse_failed');
    await uploadIn(dialog, {
      name: 'broken.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('这不是一份能读的简历'),
    });
    const failed = copyLine(dialog, 'prep.resume_parse_failed');
    await expect(failed).toBeVisible();
    await expect(failed).toHaveText(COPY['prep.resume_parse_failed']);
    await expect(failed).toHaveAttribute('data-copy-key', 'prep.resume_parse_failed');
    await expect(copyLine(dialog, 'upload.scanned_pdf')).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: '删除岗位卡' })).toHaveCount(0);
  });

  test('扫描版 PDF 显示 prep.resume_parse_failed', async ({ page }) => {
    const dialog = await openNew(page);
    await setScenario(page, 'scanned_pdf');
    await uploadIn(dialog, {
      name: 'scan.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n'),
    });
    const failed = copyLine(dialog, 'prep.resume_parse_failed');
    await expect(failed).toBeVisible();
    await expect(failed).toHaveText(COPY['prep.resume_parse_failed']);
    await expect(copyLine(dialog, 'upload.scanned_pdf')).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toBeHidden();
  });

  test('删除简历后新建的岗位卡回到无简历态', async ({ page }) => {
    test.setTimeout(90_000);
    const dialog = await openNew(page);
    await fillCard(dialog, '数据开发');
    await uploadIn(dialog, {
      name: RESUME_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from('熟悉 Hive SQL'),
    });
    await expect(dialog.getByText(SUCCESS_LINE)).toBeVisible();
    await expect(copyLine(dialog, 'prep.resume_pending')).toHaveCount(0);
    await dialog.getByRole('button', { name: '删除简历' }).click();
    const confirm = page.getByRole('dialog', { name: '删除这份简历？' });
    await expect(copyLine(confirm, 'prep.resume_delete_confirm')).toHaveText(
      COPY['prep.resume_delete_confirm'],
    );
    await confirm.getByRole('button', { name: '确认删除' }).click();
    await expect(confirm).toBeHidden();
    await expect(dialog.getByText(SUCCESS_LINE)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '删除简历' })).toHaveCount(0);
    const resumeSelect = dialog.getByRole('combobox', { name: '已有简历' });
    await expect(resumeSelect).toHaveValue('');
    await expect(resumeSelect.locator('option')).toHaveCount(1);
    await expect(resumeSelect.locator('option')).toHaveText('不选简历');
    await expect(dialog.getByRole('textbox', { name: 'JD' })).toHaveValue(JD);
    await expect(dialog.getByRole('button', { name: '删除岗位卡' })).toHaveCount(0);
    await dialog.getByRole('button', { name: '保存并解析' }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole('button', { name: /示例公司\s+·\s+无简历/ })).toBeVisible();
    await page.getByRole('button', { name: '生成', exact: true }).click();
    await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('link', { name: '1c 简历匹配度' }).click();
    await expect(page).toHaveURL(/\/prep\/match$/);
    const j1 = page.locator('[data-cell="J1"]');
    await expect(j1).toBeVisible();
    await expect(copyLine(j1, 'prep.match_no_resume')).toHaveText(COPY['prep.match_no_resume']);
    await expect(page.getByRole('button', { name: COPY['prep.upload_resume_cta'] })).toBeVisible();
    await expect(page.getByText('86/100')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '删除岗位卡' })).toHaveCount(0);
  });
});

test('resume_upload_enabled 关闭时简历上传入口隐藏', async ({ page }) => {
  await installFetch(page, 'upload-off');
  await loginOnboarded(page);
  await openPrep(page);
  const dialog = await openNew(page);
  await expect(copyLine(dialog, 'prep.resume_upload_disabled')).toHaveText(
    COPY['prep.resume_upload_disabled'],
  );
  await expect(dialog.getByRole('button', { name: /上传简历/ })).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: '已有简历' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /上传 JD/ })).toBeVisible();
  await expect(dialog.getByLabel('JD')).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
});
