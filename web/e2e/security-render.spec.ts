/**
 * T47-07：上传与渲染安全（AC-G-7）。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。只在 Chromium 上跑。
 * 扩展名是 .pdf 但文件头不是 PDF，应提示 upload.bad_type。
 * 条目详解里的 script、img onerror、svg onload、iframe、原始 HTML、javascript: 链接，
 * 保存后打开详情和刷新后都不得执行、不得变成可执行节点；一旦执行，本用例直接变红。
 */
import { expect, test, type Page } from '@playwright/test';
import { t } from '@/lib/i18n';
import { loginOnboarded } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const MARKER = '__t47Xss';
const BODY = [
  `说明 <script>window.${MARKER}=1;alert(1)</script> 结束`,
  '',
  `<img src="x" onerror="window.${MARKER}=1;alert(1)">`,
  '',
  `<svg onload="window.${MARKER}=1;alert(1)"></svg>`,
  '',
  `<iframe src="javascript:window.${MARKER}=1"></iframe>`,
  `<iframe srcdoc="<script>parent.${MARKER}=1</script>"></iframe>`,
  '',
  `<div onclick="window.${MARKER}=1">raw</div> <a href="javascript:window.${MARKER}=1">raw</a>`,
  '',
  `[x](javascript:window.${MARKER}=1) [y](jav&#x61;script:window.${MARKER}=1)`,
].join('\n');
const BAD_PDF = Buffer.from('<html><script>alert(1)</script></html>');

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function filesPost(response: { url: () => string; request: () => { method: () => string } }) {
  return (
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/files')
  );
}

test('扩展名是 .pdf 但文件头不是 PDF 时提示 upload.bad_type', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(`${dialog.type()}:${dialog.message()}`);
    await dialog.dismiss();
  });

  await loginOnboarded(page);
  await page
    .locator('[data-page="P04"]')
    .getByRole('button', { name: '录入', exact: true })
    .click();
  const drawer = page.getByRole('dialog', { name: '录入' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('tab', { name: '上传文件' }).click();

  const pending = page.waitForResponse(filesPost);
  await page.getByTestId('upload-input').setInputFiles({
    name: 'notes.pdf',
    mimeType: 'application/pdf',
    buffer: BAD_PDF,
  });
  const rejected = await pending;
  expect(rejected.status()).toBe(415);
  expect(await rejected.json()).toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });

  const alert = drawer.getByRole('alert').filter({ hasText: t('upload.bad_type', { ext: 'pdf' }) });
  await expect(alert).toHaveCount(1);
  await expect(alert).toHaveAttribute('data-copy-key', 'upload.bad_type');
  await expect(drawer.getByTestId('uploaded')).toHaveCount(0);
  expect(dialogs).toEqual([]);
});

type Counts = 'scripts' | 'onerror' | 'svgOnload' | 'handlers' | 'iframes' | 'jsHrefs' | 'badHrefs';
type Shot = Record<Counts, number> & { marked: boolean; htmlDialogs: number };

async function shotOf(page: Page): Promise<Shot> {
  const detail = page.getByTestId('detail-content');
  await expect(detail).toContainText('<script>');
  await expect(detail).toContainText('onerror');
  await expect(detail).toContainText('javascript:');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const dom = await page.locator('[data-page="P05-detail"]').evaluate((root) => ({
    scripts: root.querySelectorAll('script').length,
    onerror: root.querySelectorAll('[onerror]').length,
    svgOnload: root.querySelectorAll('svg[onload]').length,
    handlers: root.querySelectorAll('[onload], [onclick]').length,
    iframes: root.querySelectorAll('iframe').length,
    jsHrefs: root.querySelectorAll('a[href^="javascript:" i]').length,
    badHrefs: Array.from(root.querySelectorAll('[data-testid="detail-content"] a[href]')).filter(
      (a) => !/^(https?:|mailto:)/i.test(a.getAttribute('href') ?? ''),
    ).length,
  }));
  const marked = await page.evaluate((name) => {
    const value = (window as unknown as Record<string, unknown>)[name];
    return value != null && value !== false;
  }, MARKER);
  const htmlDialogs = await page.getByRole('dialog').count();
  return { ...dom, marked, htmlDialogs };
}

test('条目正文含 script / img onerror / svg onload / iframe / 原始 HTML / javascript: 链接均不执行', async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(`${dialog.type()}:${dialog.message()}`);
    await dialog.dismiss();
  });

  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED })).toBeVisible();
  await page.getByRole('link', { name: SEEDED }).click();
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
  await page.getByRole('link', { name: '编辑' }).click();
  await expect(page.getByRole('textbox', { name: '详解' })).toBeVisible();
  await page.getByRole('textbox', { name: '详解' }).fill(BODY);

  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      /\/api\/v1\/entries\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const saved = await pending;
  expect(saved.ok()).toBe(true);
  const sent = saved.request().postDataJSON() as { content_md?: string };
  expect(sent.content_md).toContain('<script>');
  expect(sent.content_md).toContain('onerror');

  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
  const opened = await shotOf(page);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
  const again = await shotOf(page);

  const zero = { scripts: 0, onerror: 0, svgOnload: 0, handlers: 0, iframes: 0, jsHrefs: 0 };
  expect(dialogs).toEqual([]);
  for (const shot of [opened, again]) {
    expect(shot).toEqual({ ...zero, badHrefs: 0, marked: false, htmlDialogs: 0 });
  }
});
