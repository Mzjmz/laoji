/**
 * T42-09：读书会话存入知识库（AC-13-1）。浏览器 MSW，不走制作 PPT。
 * /reading 与知识库的操作都用 getByRole，和 T42-11 对齐。
 * 确认入库不 invalidate spaces。useSpaces 的 staleTime 是 30s，登录时拉过的列表在这 30 秒内不会重取。
 * 打开知识库前把页面时钟拨过 31 秒，分类才会出现。立刻打开的那条标 test.fail（DEFECT）。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const BOOK = '虚构夜航';
const PARTS = ['观点', '金句', '感悟'] as const;

test.use({ viewport: { width: 1440, height: 900 } });

type Saved = { id?: string; title?: string; category_id?: string; source_type?: string };

function mainNav(page: Page) {
  return page.getByRole('navigation', { name: '主导航' });
}

function bookCategory(page: Page) {
  return page.getByRole('link', { name: new RegExp(`^${BOOK}\\s+\\d+$`) });
}

function entryLink(page: Page, part: string) {
  return page.getByRole('link', { name: `${BOOK}·${part}`, exact: true });
}

async function openReading(page: Page) {
  await mainNav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
}

async function createBook(page: Page) {
  await page.getByRole('button', { name: '新建读书会话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByRole('textbox', { name: '书名' }).fill(BOOK);
  await dialog.getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeVisible();
  await expect(page.getByRole('button', { name: '存入知识库' })).toBeEnabled();
}

/** 读书空间里同名分类的 id。mock 不校验 Authorization，页面 fetch 即可。 */
async function bookCategoryIds(page: Page): Promise<string[]> {
  return page.evaluate(async (name) => {
    const spaces = (await fetch('/api/v1/spaces').then((r) => r.json())) as {
      id?: string;
      type?: string;
    }[];
    const reading = spaces.find((s) => s.type === 'reading');
    if (!reading?.id) return [];
    const cats = (await fetch(`/api/v1/spaces/${reading.id}/categories`).then((r) => r.json())) as {
      id?: string;
      name?: string;
    }[];
    return cats.filter((c) => c.name === name).map((c) => c.id ?? '');
  }, BOOK);
}

async function confirmSave(page: Page): Promise<Saved[]> {
  await page.getByRole('button', { name: '存入知识库' }).click();
  const dialog = page.getByRole('dialog', { name: '存入知识库' });
  for (const part of PARTS) {
    await expect(dialog.getByText(`${BOOK}·${part}`, { exact: true })).toBeVisible();
  }
  await expect(dialog.getByText(/这本书已经有/)).toHaveCount(0);
  const pending = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      /\/organize\/[^/]+\/confirm$/.test(new URL(r.url()).pathname),
  );
  await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const res = await pending;
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Saved[];
  expect(body).toHaveLength(PARTS.length);
  expect(body.every((e) => e.source_type === 'reading')).toBe(true);
  await expect(dialog).toBeHidden();
  return body;
}

function categoryOf(rows: Saved[]): string {
  const id = rows[0]?.category_id;
  if (!id) throw new Error('confirm response missing category_id');
  return id;
}

/** 拨过 spaces 的 30 秒新鲜期，再进知识库，让列表重取。 */
async function openKnowledge(page: Page) {
  await page.clock.fastForward(31_000);
  const spaces = page.waitForResponse((r) => {
    if (r.request().method() !== 'GET') return false;
    return new URL(r.url()).pathname === '/api/v1/spaces';
  });
  await mainNav(page).getByRole('link', { name: '知识库', exact: true }).click();
  await spaces;
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function showBook(page: Page): Promise<string> {
  await openKnowledge(page);
  await expect(page.getByRole('link', { name: /读书 · 系统空间/ })).toBeVisible();
  const cat = bookCategory(page);
  await expect(cat).toBeVisible();
  const href = await cat.getAttribute('href');
  if (!href) throw new Error('book category link has no href');
  const listed = page.waitForResponse((r) => {
    if (r.request().method() !== 'GET') return false;
    const u = new URL(r.url());
    return u.pathname === '/api/v1/entries' && u.searchParams.has('category_id');
  });
  await cat.click();
  const res = await listed;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { items?: Saved[] };
  const items = body.items ?? [];
  for (const part of PARTS) {
    expect(items.some((e) => e.title === `${BOOK}·${part}` && e.source_type === 'reading')).toBe(
      true,
    );
    const link = entryLink(page, part);
    await expect(link).toHaveCount(1);
    await expect(page.getByRole('listitem').filter({ hasText: `${BOOK}·${part}` })).toContainText(
      /读书 · \d{2}-\d{2}/,
    );
  }
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(BOOK) })).toBeVisible();
  return href;
}

async function deleteBookCategory(page: Page) {
  await page.getByRole('button', { name: `删除 ${BOOK}` }).click();
  const ask = page.getByRole('dialog').filter({ hasText: `确定删除分类「${BOOK}」？` });
  await ask.getByRole('button', { name: '删除', exact: true }).click();
  const mode = page.getByRole('dialog', { name: `删除分类「${BOOK}」` });
  await mode.getByRole('radio', { name: /一起删除/ }).check();
  const pending = page.waitForResponse(
    (r) => r.request().method() === 'DELETE' && r.url().includes('/api/v1/categories/'),
  );
  await mode.getByRole('button', { name: '确认删除' }).click();
  expect((await pending).status()).toBe(204);
  await expect(bookCategory(page)).toHaveCount(0);
}

async function backToBook(page: Page) {
  await mainNav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  await page.getByRole('button', { name: BOOK, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeVisible();
}

test('AC-13-1 确认后读书空间出现书名分类与读书来源条目，删除分类后再存会重建', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: /读书 · 系统空间/ })).toHaveCount(0);

  await openReading(page);
  await createBook(page);
  expect(await bookCategoryIds(page)).toEqual([]);

  const firstId = categoryOf(await confirmSave(page));
  expect(await bookCategoryIds(page)).toEqual([firstId]);
  const href = await showBook(page);
  expect(href).toContain(firstId);

  await deleteBookCategory(page);
  expect(await bookCategoryIds(page)).toEqual([]);

  await backToBook(page);
  const secondId = categoryOf(await confirmSave(page));
  expect(secondId).not.toBe(firstId);
  expect(await bookCategoryIds(page)).toEqual([secondId]);
  const rebuilt = await showBook(page);
  expect(rebuilt).toContain(secondId);
  expect(rebuilt).not.toBe(href);
});

test.fail('确认后立刻打开知识库就能看到以书名命名的分类', async ({ page }) => {
  // DEFECT: ReadingScreen 确认后只关掉弹层，不 invalidate ['spaces']。
  // 登录落到 P04 时 useSpaces 已经缓存（staleTime 30s）。马上点「知识库」仍是旧列表，
  // 读书空间和书名分类都不出现。数据已在 mock 里，拨过 30 秒的用例能看到。不改 src。
  await loginOnboarded(page);
  await openReading(page);
  await createBook(page);
  const saved = await confirmSave(page);
  expect(await bookCategoryIds(page)).toEqual([categoryOf(saved)]);
  await mainNav(page).getByRole('link', { name: '知识库', exact: true }).click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(bookCategory(page)).toBeVisible({ timeout: 3_000 });
});
