/**
 * T43-06：条目详情、删除与版本。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。只在 Chromium 上跑。
 * 选择器与 T42-06 / T42-07 同页，一律 getByRole。
 * 不点开 AI 整理对比，不覆盖 smoke 的未保存草稿。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const NEXT_TITLE = '星型模型改成总线';
const NEXT_QUESTION = '总线和雪花差在哪';
const NEXT_BODY = '事实表居中，维度表不再拆层。';
const SPACE = '数据开发';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function entryWrite(response: Response, method: 'GET' | 'PATCH' | 'DELETE') {
  return (
    response.request().method() === method &&
    /\/api\/v1\/entries\/[^/]+$/.test(new URL(response.url()).pathname)
  );
}

async function openSeeded(page: Page) {
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED })).toBeVisible();
  const pending = page.waitForResponse((response) => entryWrite(response, 'GET'));
  await page.getByRole('link', { name: SEEDED }).click();
  const loaded = await pending;
  expect(loaded.ok()).toBe(true);
  const body = (await loaded.json()) as { id?: string; version?: number; title?: string };
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
  return body;
}

test('从知识库进入详情，保存后版本加 1 且详情换成新内容', async ({ page }) => {
  const patches: number[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'PATCH') return;
    if (!/\/api\/v1\/entries\/[^/]+$/.test(new URL(request.url()).pathname)) return;
    const version = (request.postDataJSON() as { version?: number }).version;
    if (typeof version === 'number') patches.push(version);
  });

  const opened = await openSeeded(page);
  const version = opened.version;
  expect(typeof version).toBe('number');
  expect(opened.id).toBeTruthy();

  await page.getByRole('link', { name: '编辑' }).click();
  await expect(page.getByRole('textbox', { name: '标题' })).toHaveValue(SEEDED);
  await page.getByRole('textbox', { name: '标题' }).fill(NEXT_TITLE);
  await page.getByRole('textbox', { name: '问题' }).fill(NEXT_QUESTION);
  await page.getByRole('textbox', { name: '详解' }).fill(NEXT_BODY);

  const pending = page.waitForResponse((response) => entryWrite(response, 'PATCH'));
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const saved = await pending;
  expect(saved.ok()).toBe(true);
  const sent = saved.request().postDataJSON() as {
    version?: number;
    title?: string;
    question?: string;
    content_md?: string;
  };
  expect(sent).toMatchObject({
    version,
    title: NEXT_TITLE,
    question: NEXT_QUESTION,
    content_md: NEXT_BODY,
  });
  const updated = (await saved.json()) as { version?: number; title?: string };
  expect(updated.version).toBe((version ?? 0) + 1);
  expect(updated.title).toBe(NEXT_TITLE);
  expect(patches).toEqual([version]);

  await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${opened.id}$`));
  await expect(page.getByRole('heading', { level: 1, name: NEXT_TITLE })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toHaveCount(0);
  await expect(page.getByText(NEXT_QUESTION)).toBeVisible();
  await expect(page.getByText(NEXT_BODY)).toBeVisible();
  await expect(page.getByText('维度表规范化')).toHaveCount(0);

  const reread = page.waitForResponse((response) => entryWrite(response, 'GET'));
  await page.reload();
  const again = await reread;
  expect(again.ok()).toBe(true);
  const fresh = (await again.json()) as { version?: number; title?: string; content_md?: string };
  expect(fresh.version).toBe((version ?? 0) + 1);
  expect(fresh.title).toBe(NEXT_TITLE);
  expect(fresh.content_md).toBe(NEXT_BODY);
  await expect(page.getByRole('heading', { level: 1, name: NEXT_TITLE })).toBeVisible();
  await expect(page.getByText(NEXT_BODY)).toBeVisible();
});

test('确认删除后条目从列表消失，刷新仍不在', async ({ page }) => {
  await openSeeded(page);
  await page.getByRole('button', { name: '删除', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: SEEDED });
  await expect(dialog.getByRole('heading', { name: SEEDED })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();
  const confirm = dialog.getByRole('button', { name: '删除', exact: true });
  await expect(confirm).toBeEnabled();

  const pending = page.waitForResponse((response) => entryWrite(response, 'DELETE'));
  await confirm.click();
  const removed = await pending;
  expect(removed.status()).toBe(204);

  await expect(page.getByRole('heading', { level: 1, name: SPACE })).toBeVisible();
  await expect(page.getByRole('link', { name: SEEDED })).toHaveCount(0);
  await expect(page.getByText('当前分类还没有条目')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: SPACE })).toBeVisible();
  await expect(page.getByRole('link', { name: SEEDED })).toHaveCount(0);
  await expect(page.getByText('当前分类还没有条目')).toBeVisible();
});

test('详情上能看到 AI 整理此条目，不进入整理对比', async ({ page }) => {
  await openSeeded(page);
  const organize = page.getByRole('button', { name: 'AI 整理此条目' });
  await expect(organize).toBeVisible();
  await expect(organize).toBeEnabled();
  await expect(page.getByRole('dialog', { name: 'AI 整理此条目' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /选择第/ })).toHaveCount(0);
});
