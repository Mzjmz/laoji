/**
 * T48-01：条目与上传护栏。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。只在 Chromium 上跑。
 * 选择器用 getByRole。不重复 kb-crud 的改名、软删和迁移刷新，
 * 不重复 kb-entry 的保存加版本、删除条目和整理按钮，
 * 也不覆盖伪 PDF（扩展名是 pdf、文件头不是 %PDF-）。
 */
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { t } from '@/lib/i18n';
import { loginOnboarded } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const EXTRA = ['护栏条目甲', '护栏条目乙'] as const;
const CATEGORY = '数据建模';
const SPACE = '数据开发';
const THREE = [SEEDED, ...EXTRA];

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function apiPath(response: Response, method: string, pattern: RegExp) {
  return response.request().method() === method && pattern.test(new URL(response.url()).pathname);
}

function categoryDelete(page: Page) {
  return page.waitForResponse((response) =>
    apiPath(response, 'DELETE', /\/api\/v1\/categories\/[^/]+$/),
  );
}

/** 一页，正文 19 个可见字。文件头是 %PDF-，不是缺魔数的伪 PDF。 */
function sparsePdf() {
  const text = 'a'.repeat(19);
  const stream = `BT (${text}) Tj ET`;
  return Buffer.from(
    [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj',
      `4 0 obj << /Length ${stream.length} >> stream`,
      stream,
      'endstream endobj',
      'trailer << /Root 1 0 R >>',
      '%%EOF',
      '',
    ].join('\n'),
    'utf8',
  );
}

async function addTwoEntries(page: Page) {
  await page.evaluate(
    async (titles) => {
      const spaces = (await (await fetch('/api/v1/spaces')).json()) as {
        id: string;
        name: string;
      }[];
      const space = spaces.find((item) => item.name === '数据开发');
      if (!space) throw new Error('missing space');
      const cats = (await (await fetch(`/api/v1/spaces/${space.id}/categories`)).json()) as {
        id: string;
        name: string;
      }[];
      const cat = cats.find((item) => item.name === '数据建模');
      if (!cat) throw new Error('missing category');
      for (const title of titles) {
        const res = await fetch('/api/v1/entries', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            space_id: space.id,
            category_id: cat.id,
            title,
            content_md: '护栏正文',
            status: 'active',
            source_type: 'manual',
          }),
        });
        if (!res.ok) throw new Error(`create ${title} ${res.status}`);
      }
    },
    [...EXTRA],
  );
}

async function openUpload(page: Page) {
  await loginOnboarded(page);
  await page.getByRole('button', { name: '录入', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '录入' });
  await drawer.getByRole('tab', { name: '上传文件' }).click();
  return drawer;
}

function copyLine(root: Locator, key: string) {
  return root.locator(`[data-copy-key="${key}"]`);
}

test('AC-04-2 分类下有 3 条条目时，删除必须选移到其他分类或一起删除', async ({ page }) => {
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED })).toBeVisible();
  await addTwoEntries(page);
  await page.getByRole('link', { name: CATEGORY }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(CATEGORY);
  for (const title of THREE) await expect(page.getByRole('link', { name: title })).toBeVisible();

  await page.getByRole('button', { name: `删除 ${CATEGORY}` }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText(`确定删除分类「${CATEGORY}」？`);
  const blocked = categoryDelete(page);
  await ask.getByRole('button', { name: '删除', exact: true }).click();
  const conflict = await blocked;
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({
    code: 'STATE_CONFLICT',
    details: { reason: 'mode_required', entry_count: 3 },
  });

  const dialog = page.getByRole('dialog', { name: `删除分类「${CATEGORY}」` });
  await expect(dialog.getByText('分类下有 3 条，请选择处理方式')).toBeVisible();
  const confirm = dialog.getByRole('button', { name: '确认删除' });
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByRole('radio', { name: '移到其他分类' })).toBeEnabled();
  await expect(dialog.getByRole('radio', { name: '一起删除（3 条条目会被删除）' })).toBeEnabled();

  await dialog.getByRole('radio', { name: '移到其他分类' }).check();
  await expect(dialog.getByRole('combobox', { name: '目标分类' })).toBeVisible();
  await expect(confirm).toBeEnabled();

  await dialog.getByRole('radio', { name: '一起删除（3 条条目会被删除）' }).check();
  const pending = categoryDelete(page);
  await confirm.click();
  const removed = await pending;
  expect(removed.status()).toBe(204);
  expect(removed.request().postDataJSON()).toEqual({ mode: 'delete_all' });

  await expect(page.getByRole('link', { name: CATEGORY })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: SPACE })).toBeVisible();
  for (const title of THREE) await expect(page.getByRole('link', { name: title })).toHaveCount(0);
});

test('AC-05-1 标题为空时保存不可用，并提示必填', async ({ page }) => {
  await loginOnboarded(page);
  await page.getByRole('link', { name: SEEDED }).click();
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
  await page.getByRole('link', { name: '编辑' }).click();

  const title = page.getByRole('textbox', { name: '标题' });
  const save = page.getByRole('button', { name: '保存', exact: true });
  const required = page.getByRole('alert').filter({ hasText: '标题必填' });
  await expect(title).toHaveValue(SEEDED);
  await expect(save).toBeEnabled();
  await expect(title).toHaveAttribute('aria-invalid', 'false');
  await expect(required).toHaveCount(0);

  await title.fill('');
  await expect(save).toBeDisabled();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(required).toBeVisible();

  await title.fill('   ');
  await expect(save).toBeDisabled();
  await expect(required).toBeVisible();
});

test('AC-05-3 每页少于 20 字的 PDF 提示 upload.scanned_pdf', async ({ page }) => {
  const drawer = await openUpload(page);
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/files(?:\?|$)/.test(new URL(response.url()).pathname),
  );
  await drawer.getByTestId('upload-input').setInputFiles({
    name: 'sparse-page.pdf',
    mimeType: 'application/pdf',
    buffer: sparsePdf(),
  });
  const uploaded = await pending;
  expect(uploaded.status()).toBe(422);
  expect(await uploaded.json()).toMatchObject({ code: 'SCANNED_PDF' });
  await expect(copyLine(drawer, 'upload.scanned_pdf')).toHaveText(t('upload.scanned_pdf'));
  await expect(drawer.getByText(/已上传/)).toHaveCount(0);
});

test('AC-05-5 选择 .docx 提示 upload.bad_type', async ({ page }) => {
  let posted = 0;
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    if (/\/api\/v1\/files(?:\?|$)/.test(new URL(request.url()).pathname)) posted += 1;
  });
  const drawer = await openUpload(page);
  await drawer.getByTestId('upload-input').setInputFiles({
    name: 'notes.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from('PK'),
  });
  await expect(copyLine(drawer, 'upload.bad_type')).toHaveText(
    t('upload.bad_type', { ext: 'docx' }),
  );
  await expect(drawer.getByText(/已上传/)).toHaveCount(0);
  expect(posted).toBe(0);
});
