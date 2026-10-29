/** T48-04：对话与读书主流程。Chromium、MSW、getByRole。不改 fe-b-chat.ts。 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const FIRST = '你好世界这是一个很长的问题呀';
const AUTO = `关于${[...FIRST.trim()].slice(0, 12).join('')}`;
const SECOND = '后来说的另一句完全不同呀哈';
const WOULD = `关于${[...SECOND.trim()].slice(0, 12).join('')}`;
const MANUAL = '手改的标题';
const FALLBACK = `${'甲'.repeat(29)}😀`;
const SOURCE = `${FALLBACK}丙丁`;
const CITE_Q = '数据倾斜怎么办';
const PLAIN_Q = '再随便说一句';
const BOOK = '边界之书';
const AGAIN = '再存手记';
const NOTE = '把复杂度关在边界里';
const PARTS = ['观点', '金句', '感悟'] as const;
const CITE_TITLES = ['数据倾斜的处理', 'Flink 检查点', '星型模型'] as const;

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
type Note = {
  id: string;
  title: string;
  content_md: string;
  category_id: string;
  source_type: string;
};

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');
test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(90_000);

function mainNav(page: Page) {
  return page.getByRole('navigation', { name: '主导航' });
}

function todayItem(page: Page, index: number) {
  return page
    .getByRole('heading', { name: '今天', exact: true, level: 2 })
    .locator('..')
    .getByRole('listitem')
    .nth(index);
}

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    const w = window as Window & {
      __laojiArm?: { urlIncludes: string; method: string; headers: Record<string, string> }[];
    };
    w.__laojiArm = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = (w.__laojiArm ?? []).find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (!hit) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const [key, value] of Object.entries(hit.headers)) headers.set(key, value);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    (window as Window & { __laojiArm?: typeof next }).__laojiArm = next;
  }, rules);
}

async function openChat(page: Page) {
  await mainNav(page).getByRole('link', { name: '对话', exact: true }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await expect(page.getByRole('button', { name: '+ 新建对话', exact: true })).toBeVisible();
}

async function openReading(page: Page) {
  await mainNav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
}

async function createChat(page: Page) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations(?:\?|$)/.test(response.url()),
  );
  await page.getByRole('button', { name: '+ 新建对话', exact: true }).click();
  expect((await pending).ok()).toBeTruthy();
}

async function sendComposer(page: Page, name: string, text: string): Promise<Response> {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(response.url()),
  );
  await page.getByRole('textbox', { name, exact: true }).fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const res = await pending;
  expect(res.ok()).toBeTruthy();
  return res;
}

async function renameConversation(page: Page, from: string, to: string) {
  const item = page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: from, exact: true }),
  });
  await item.getByRole('button', { name: '会话菜单', exact: true }).click();
  await item.getByRole('button', { name: '重命名', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '重命名' });
  await dialog.getByRole('textbox', { name: '会话标题', exact: true }).fill(to);
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().includes('/api/v1/conversations/'),
  );
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  expect((await pending).ok()).toBeTruthy();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: to, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: from, exact: true })).toHaveCount(0);
}

async function createBook(page: Page, title: string) {
  await page.getByRole('button', { name: '新建读书会话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByRole('textbox', { name: '书名' }).fill(title);
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: `《${title}》` })).toBeVisible();
}

function asNotes(body: unknown): Note[] {
  if (!Array.isArray(body)) throw new Error('confirm body is not a list');
  return body.map((row) => {
    const note = row as Partial<Note>;
    if (!note.id || !note.title || !note.category_id) throw new Error('confirm row missing fields');
    return {
      id: note.id,
      title: note.title,
      content_md: note.content_md ?? '',
      category_id: note.category_id,
      source_type: note.source_type ?? '',
    };
  });
}

async function openDeposit(page: Page) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/organize',
  );
  await page.getByRole('button', { name: '存入知识库', exact: true }).click();
  expect((await pending).ok()).toBeTruthy();
  const dialog = page.getByRole('dialog', { name: '存入知识库' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function confirmDeposit(page: Page): Promise<Note[]> {
  const dialog = page.getByRole('dialog', { name: '存入知识库' });
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/organize\/[^/]+\/confirm$/.test(new URL(response.url()).pathname),
  );
  await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const res = await pending;
  expect(res.status()).toBe(201);
  const notes = asNotes(await res.json());
  await expect(dialog).toBeHidden();
  return notes;
}

async function entryOf(page: Page, id: string): Promise<Note> {
  return page.evaluate(async (entryId) => {
    const res = await fetch(`/api/v1/entries/${entryId}`);
    if (!res.ok) throw new Error(String(res.status));
    const note = (await res.json()) as Partial<Note>;
    return {
      id: note.id ?? '',
      title: note.title ?? '',
      content_md: note.content_md ?? '',
      category_id: note.category_id ?? '',
      source_type: note.source_type ?? '',
    };
  }, id);
}

async function qaQuota(page: Page) {
  return page.evaluate(async () => {
    const body = (await fetch('/api/v1/quota').then((r) => r.json())) as {
      items?: { key?: string; used?: number; remaining?: number; limit?: number }[];
    };
    const item = body.items?.find((row) => row.key === 'qa_daily');
    return { used: item?.used ?? -1, remaining: item?.remaining ?? -1, limit: item?.limit ?? -1 };
  });
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('AC-10-1 首句后自动标题并置顶，标题失败取前 30 个码点，手动改名不被覆盖', async ({ page }) => {
  expect([...FALLBACK]).toHaveLength(30);
  expect([...SOURCE].slice(0, 30).join('')).toBe(FALLBACK);
  expect([...SOURCE][30]).toBe('丙');

  await loginOnboarded(page);
  await openChat(page);
  await createChat(page);
  await expect(page.getByRole('button', { name: '未命名', exact: true })).toHaveCount(1);
  await createChat(page);
  const untitled = page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: '未命名', exact: true }),
  });
  await expect(untitled).toHaveCount(2);
  const older = untitled.nth(1).getByRole('button', { name: '未命名', exact: true });
  await older.click();
  await expect(older).toHaveAttribute('aria-current', 'true');

  await sendComposer(page, '继续说…', FIRST);
  await expect(page.getByRole('heading', { level: 1, name: AUTO, exact: true })).toBeVisible();
  await expect(todayItem(page, 0).getByRole('button', { name: AUTO, exact: true })).toBeVisible();
  await expect(
    todayItem(page, 1).getByRole('button', { name: '未命名', exact: true }),
  ).toBeVisible();

  await renameConversation(page, AUTO, MANUAL);
  await sendComposer(page, '继续说…', SECOND);
  await expect(page.locator('article[data-role="user"]').last()).toContainText(SECOND);
  await expect(page.getByRole('heading', { level: 1, name: MANUAL, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: WOULD, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: AUTO, exact: true })).toHaveCount(0);
  await expect(todayItem(page, 0).getByRole('button', { name: MANUAL, exact: true })).toBeVisible();

  const untitledNow = page.getByRole('button', { name: '未命名', exact: true });
  await untitledNow.click();
  await expect(untitledNow).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('heading', { level: 1, name: '对话', exact: true })).toBeVisible();
  await arm(page, [
    { urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-title-fail': '1' } },
  ]);
  await sendComposer(page, '继续说…', SOURCE);
  await arm(page, []);
  await expect(page.getByRole('heading', { level: 1, name: FALLBACK, exact: true })).toBeVisible();
  await expect(
    todayItem(page, 0).getByRole('button', { name: FALLBACK, exact: true }),
  ).toBeVisible();
  await expect(todayItem(page, 1).getByRole('button', { name: MANUAL, exact: true })).toBeVisible();
});

test('AC-10-2 打开引用知识库后回答带引用，关闭后没有引用编号', async ({ page }) => {
  await loginOnboarded(page);
  await openChat(page);
  await page.getByRole('checkbox', { name: '引用知识库' }).check();
  await expect(page.getByRole('combobox', { name: '范围' })).toBeVisible();

  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations(?:\?|$)/.test(response.url()),
  );
  const streamed = sendComposer(page, '继续说…', CITE_Q);
  const createRes = await created;
  expect(createRes.ok()).toBeTruthy();
  expect(createRes.request().postDataJSON()).toMatchObject({ type: 'chat', use_kb: true });
  const cited = await streamed;
  expect(await cited.text()).toContain('event: citations');

  const on = page.locator('article[data-role="assistant"]');
  await expect(on).toHaveCount(1);
  for (const [index, title] of CITE_TITLES.entries()) {
    const n = index + 1;
    await expect(on.locator(`[data-cite="${n}"]`)).toHaveText(`[${n}]`);
    await expect(on.locator(`[data-cite-card="${n}"]`)).toContainText(title);
  }

  const patched = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().includes('/api/v1/conversations/'),
  );
  await page.getByRole('checkbox', { name: '引用知识库' }).uncheck();
  const patch = await patched;
  expect(patch.ok()).toBeTruthy();
  expect(patch.request().postDataJSON()).toMatchObject({ use_kb: false });
  await expect(page.getByRole('combobox', { name: '范围' })).toHaveCount(0);

  const plain = await sendComposer(page, '继续说…', PLAIN_Q);
  expect(await plain.text()).not.toContain('event: citations');
  await expect(page.locator('article[data-role="assistant"]')).toHaveCount(2);
  const off = page.locator('article[data-role="assistant"]').last();
  await expect(off).toContainText('不引用知识库');
  await expect(off.locator('[data-cite]')).toHaveCount(0);
  await expect(off.locator('[data-cite-card]')).toHaveCount(0);
  await expect(off).not.toHaveText(/\[\d+\]/);
  await expect(on.first().locator('[data-cite="1"]')).toBeVisible();
});

test('AC-11-2 读书会话发送笔记后返回观点、金句、章节、感悟，问答计 1 次', async ({ page }) => {
  await loginOnboarded(page);
  await openReading(page);
  await createBook(page, BOOK);
  const badge = page.locator('[data-quota="qa_daily"]');
  await expect(badge).toHaveText('问答 今日剩余 50/50');
  await expect(page.locator('article[data-role="assistant"]')).toHaveCount(0);
  expect(await qaQuota(page)).toEqual({ used: 0, remaining: 50, limit: 50 });

  await sendComposer(page, '说说你的想法…', NOTE);
  const answer = page.locator('article[data-role="assistant"]');
  await expect(answer).toHaveCount(1);
  await expect(page.locator('article[data-role="user"]')).toContainText(NOTE);
  await expect(answer).toContainText('观点：笔记已收成可复述的判断。');
  await expect(answer).toContainText('金句：好的系统把复杂度关在边界里。');
  await expect(answer).toContainText(`章节：${BOOK}。`);
  await expect(answer).toContainText('感悟：先写下来，再问老己。');
  await expect(badge).toHaveText('问答 今日剩余 49/50');
  expect(await qaQuota(page)).toEqual({ used: 1, remaining: 49, limit: 50 });
});

test('AC-13-2 同一本书再存时提示已有条数，只新增不覆盖', async ({ page }) => {
  await loginOnboarded(page);
  await openReading(page);
  await createBook(page, AGAIN);

  const firstDialog = await openDeposit(page);
  await expect(firstDialog.locator('[data-copy-key="reading.kb_dup"]')).toHaveCount(0);
  for (const part of PARTS) {
    await expect(firstDialog.getByText(`${AGAIN}·${part}`, { exact: true })).toBeVisible();
  }
  const first = await confirmDeposit(page);
  expect(first).toHaveLength(PARTS.length);
  expect(new Set(first.map((note) => note.category_id)).size).toBe(1);
  const categoryId = first[0]!.category_id;
  const before = [];
  for (const note of first) {
    const stored = await entryOf(page, note.id);
    expect(stored).toMatchObject({
      id: note.id,
      title: note.title,
      category_id: categoryId,
      source_type: 'reading',
    });
    expect(stored.content_md).toContain(AGAIN);
    before.push(stored);
  }

  const again = await openDeposit(page);
  await expect(again.locator('[data-copy-key="reading.kb_dup"]')).toHaveText(
    `这本书已经有 ${before.length} 条笔记`,
  );
  for (const part of PARTS) {
    await expect(again.getByText(`${AGAIN}·${part}`, { exact: true })).toBeVisible();
  }
  const added = await confirmDeposit(page);
  expect(added).toHaveLength(PARTS.length);
  expect(added.every((note) => note.category_id === categoryId)).toBe(true);
  const oldIds = new Set(before.map((note) => note.id));
  expect(added.every((note) => !oldIds.has(note.id))).toBe(true);

  for (const note of before) {
    expect(await entryOf(page, note.id)).toEqual(note);
  }
  const listed = await page.evaluate(async (id) => {
    const res = await fetch(`/api/v1/entries?category_id=${id}&limit=50`);
    const body = (await res.json()) as { items?: { id?: string }[] };
    return (body.items ?? []).map((item) => item.id ?? '');
  }, categoryId);
  expect(listed).toHaveLength(before.length + added.length);
  for (const note of [...before, ...added]) expect(listed).toContain(note.id);

  const cats = await page.evaluate(async (name) => {
    const spaces = (await fetch('/api/v1/spaces').then((r) => r.json())) as {
      id?: string;
      type?: string;
    }[];
    const reading = spaces.find((space) => space.type === 'reading');
    if (!reading?.id) return [];
    const rows = (await fetch(`/api/v1/spaces/${reading.id}/categories`).then((r) => r.json())) as {
      id?: string;
      name?: string;
      entry_count?: number;
    }[];
    return rows
      .filter((row) => row.name === name)
      .map((row) => ({ id: row.id, name: row.name, entry_count: row.entry_count }));
  }, AGAIN);
  expect(cats).toEqual([
    { id: categoryId, name: AGAIN, entry_count: before.length + added.length },
  ]);
});
