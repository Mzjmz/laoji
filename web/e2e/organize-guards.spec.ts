/**
 * T48-02：AI 整理四条护栏。浏览器 MSW，只在 Chromium 上跑。
 * 不走 organize.spec 的主路径。登录用 e2e/helpers/login.ts。文案只用附录 F。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded, OTP } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const PART_A = '甲条独有';
const PART_B = '乙条独有';
const PART_C = '丙条独有';
const SPLIT = [`${PART_A}\n甲的说明`, `${PART_B}\n乙的说明`, `${PART_C}\n丙的说明`].join('\n\n');
const TIMEOUT_TEXT = '[mock:timeout] 原文留在抽屉里';
const DIRECT_TITLE = '直接保存探针';
const EMBED_TITLE = '向量探针甲乙丙';
const EMBED_BODY = '甲乙丙的正文留给语义';
const KEYWORD_Q = '向量探针';
const SEMANTIC_Q = '甲乙丙';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function quotaBadge(page: Page) {
  return page.locator('[data-page="P04"] [data-quota="organize_daily"]');
}

function remainingOf(text: string): number {
  const matched = text.match(/今日剩余\s*(\d+)\//);
  if (!matched?.[1]) throw new Error(`quota badge: ${text}`);
  return Number(matched[1]);
}
function organizeResponse(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/api\/v1\/organize(?:\?|$)/.test(response.url()),
  );
}
function confirmResponse(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/organize\/[^/]+\/confirm(?:\?|$)/.test(response.url()),
  );
}
function searchResponse(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/api\/v1\/search(?:\?|$)/.test(response.url()),
  );
}
async function armOrganizeQuota(page: Page) {
  await page.evaluate(() => {
    const current = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const create =
        method === 'POST' && url.includes('/api/v1/organize') && !url.includes('/confirm');
      if (!create) return current(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-organize-quota-base', 'fixture');
      if (input instanceof Request) return current(new Request(input, { headers }));
      return current(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

type EmbedFlag = { advance: boolean };

async function armEmbedScenarios(page: Page) {
  await page.evaluate(() => {
    const flag: EmbedFlag = { advance: false };
    (window as Window & { __t4802Embed?: EmbedFlag }).__t4802Embed = flag;
    const current = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const list = method === 'GET' && /\/api\/v1\/entries(?:\?|$)/.test(url);
      const search = method === 'POST' && /\/api\/v1\/search(?:\?|$)/.test(url);
      if (!(list && flag.advance) && !search) return current(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-mock-scenario', list ? 'embed_advance' : 'embed_gate');
      if (input instanceof Request) return current(new Request(input, { headers }));
      return current(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function markEmbedReady(page: Page) {
  await page.evaluate(() => {
    const flag = (window as Window & { __t4802Embed?: EmbedFlag }).__t4802Embed;
    if (!flag) throw new Error('embed flag missing');
    flag.advance = true;
  });
}

async function entryTitles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/entries?limit=50');
    const body = (await res.json()) as { items?: { title?: string }[] };
    return (body.items ?? []).map((item) => item.title ?? '');
  });
}

async function openDrawer(page: Page) {
  await page.getByTestId('open-drawer').click();
  await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
}

test('AC-06-2 拆成 3 条只勾 2 条确认：只入库 2 条，计 1 次', async ({ page }) => {
  await loginOnboarded(page);
  await armOrganizeQuota(page);
  const badge = quotaBadge(page);
  await expect(badge).toBeVisible();
  const before = remainingOf(await badge.innerText());

  await openDrawer(page);
  await page.getByTestId('drawer-text').fill(SPLIT);
  await page.getByTestId('drawer-category').selectOption({ label: '数据建模' });
  const pendingOrganize = organizeResponse(page);
  await page.getByTestId('organize').click();
  const organized = await pendingOrganize;
  expect(organized.ok()).toBe(true);
  const organizedBody = (await organized.json()) as {
    quota_remaining?: number;
    items?: { title?: string }[];
  };
  expect(organizedBody.items?.map((item) => item.title)).toEqual([PART_A, PART_B, PART_C]);
  expect(organizedBody.quota_remaining).toBe(before - 1);
  expect(await entryTitles(page)).toEqual([SEEDED]);

  await expect(page.getByTestId('organize-item')).toHaveCount(3);
  await page.getByRole('checkbox', { name: '选择第 2 条' }).uncheck();
  await expect(page.getByTestId('picked')).toHaveText('已选 2/3');

  const pendingConfirm = confirmResponse(page);
  await page.getByTestId('confirm-organize').click();
  const confirmed = await pendingConfirm;
  expect(confirmed.status()).toBe(201);
  const sent = confirmed.request().postDataJSON() as { items?: { title?: string }[] };
  expect(sent.items?.map((item) => item.title)).toEqual([PART_A, PART_C]);
  await expect(page.getByRole('status')).toHaveText('已入库 2 条');
  await expect(page.getByTestId('entry-card').filter({ hasText: PART_A })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: PART_C })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: PART_B })).toHaveCount(0);
  await expect(page.getByTestId('entry-card').filter({ hasText: SEEDED })).toBeVisible();
  await expect(badge).toHaveText(new RegExp(`今日剩余 ${before - 1}/`));
  const titles = await entryTitles(page);
  expect(titles.filter((title) => title === PART_A)).toHaveLength(1);
  expect(titles.filter((title) => title === PART_C)).toHaveLength(1);
  expect(titles).not.toContain(PART_B);
});

test('AC-06-3 整理超时：organize.timeout，原文保留，可重试，额度不变', async ({ page }) => {
  await loginOnboarded(page);
  const badge = quotaBadge(page);
  await expect(badge).toBeVisible();
  const before = await badge.innerText();

  await openDrawer(page);
  await page.getByTestId('drawer-text').fill(TIMEOUT_TEXT);
  const first = organizeResponse(page);
  await page.getByTestId('organize').click();
  expect((await first).status()).toBe(504);
  const alert = page.locator('[data-copy-key="organize.timeout"]');
  await expect(alert).toBeVisible();
  await expect(alert).toHaveText(COPY['organize.timeout']);
  await expect(page.getByTestId('drawer-text')).toHaveValue(TIMEOUT_TEXT);
  await expect(page.getByTestId('organize')).toBeEnabled();
  await expect(badge).toHaveText(before);

  const second = organizeResponse(page);
  await page.getByTestId('organize').click();
  expect((await second).status()).toBe(504);
  await expect(alert).toHaveText(COPY['organize.timeout']);
  await expect(page.getByTestId('drawer-text')).toHaveValue(TIMEOUT_TEXT);
  await expect(page.getByTestId('organize')).toBeEnabled();
  await expect(badge).toHaveText(before);
  expect(await entryTitles(page)).toEqual([SEEDED]);
});

async function loginOrganizeExhausted(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.evaluate(() => {
    const current = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await current(input, init);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (method !== 'GET' || !url.includes('/api/v1/quota')) return res;
      const body = (await res.json()) as {
        items?: { key?: string; used?: number; remaining?: number }[];
      };
      for (const item of body.items ?? []) {
        if (item.key !== 'organize_daily') continue;
        item.used = 30;
        item.remaining = 0;
      }
      const headers = new Headers(res.headers);
      headers.set('content-type', 'application/json');
      return new Response(JSON.stringify(body), { status: res.status, headers });
    }) as typeof window.fetch;
  });
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  const send = dialog.getByTestId('send-code');
  await send.click();
  await expect(send).toHaveText(/\d+s 后重发/);
  const pending = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/auth/verify') && response.request().method() === 'POST',
  );
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  await pending;
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

test('AC-06-4 整理已用 30 次：按钮置灰（S36），直接保存仍可用', async ({ page }) => {
  await loginOrganizeExhausted(page);
  const badge = quotaBadge(page);
  await expect(badge).toHaveText('AI 整理 今日剩余 0/30');

  await openDrawer(page);
  await page.getByTestId('drawer-text').fill(`${DIRECT_TITLE}\n这条不走整理`);
  const organize = page.getByTestId('organize');
  await expect(organize).toBeDisabled();
  await expect(organize).toHaveAttribute('data-cell', 'S36');
  const save = page.getByTestId('direct-save');
  await expect(save).toBeEnabled();

  await save.click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: DIRECT_TITLE })).toBeVisible();
  await expect(badge).toHaveText('AI 整理 今日剩余 0/30');
  expect(await entryTitles(page)).toEqual(expect.arrayContaining([DIRECT_TITLE, SEEDED]));
});

test('AC-06-5 入库后向量未完成显示 S11，mock 推进后语义检索可命中', async ({ page }) => {
  await loginOnboarded(page);
  await armEmbedScenarios(page);
  await openDrawer(page);
  await page.getByTestId('drawer-title').fill(EMBED_TITLE);
  await page.getByTestId('drawer-text').fill(EMBED_BODY);
  await page.getByTestId('direct-save').click();

  const card = page.getByTestId('entry-card').filter({ hasText: EMBED_TITLE });
  const hint = card.locator('[data-cell="S11"]');
  await expect(hint).toHaveAttribute('data-copy-key', 'entry.embedding_pending');
  await expect(hint).toHaveText(COPY['entry.embedding_pending']);

  await page.getByTestId('to-search').click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
  await page.getByTestId('search-mode').selectOption('keyword');
  await page.getByTestId('search-input').fill(KEYWORD_Q);
  const keyword = searchResponse(page);
  await page.getByTestId('search-submit').click();
  expect((await keyword).ok()).toBe(true);
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 关键词检索');
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await expect(page.getByTestId('match-type')).toHaveText('关键词命中');

  await page.getByTestId('search-mode').selectOption('semantic');
  const missed = searchResponse(page);
  await page.getByTestId('search-submit').click();
  const missedRes = await missed;
  expect(missedRes.ok()).toBe(true);
  expect(missedRes.request().postDataJSON()).toMatchObject({ query: KEYWORD_Q, mode: 'semantic' });
  expect(missedRes.request().headers()['x-mock-scenario']).toBe('embed_gate');
  await expect(page.locator('[data-cell="S9"]')).toBeVisible();
  await expect(page.getByTestId('search-hit')).toHaveCount(0);

  await markEmbedReady(page);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '知识库' })
    .click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  const advanced = page.waitForResponse(
    (response: Response) =>
      response.request().method() === 'GET' &&
      /\/api\/v1\/entries(?:\?|$)/.test(response.url()) &&
      response.request().headers()['x-mock-scenario'] === 'embed_advance',
  );
  await page.getByTestId('entry-sort-title_asc').click();
  expect((await advanced).ok()).toBe(true);
  await expect(card.locator('[data-cell="S11"]')).toHaveCount(0);

  await page.getByTestId('to-search').click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
  await page.getByTestId('search-mode').selectOption('semantic');
  await page.getByTestId('search-input').fill(SEMANTIC_Q);
  const hit = searchResponse(page);
  await page.getByTestId('search-submit').click();
  const hitRes = await hit;
  expect(hitRes.ok()).toBe(true);
  expect(hitRes.request().postDataJSON()).toMatchObject({ query: SEMANTIC_Q, mode: 'semantic' });
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 语义检索');
  const row = page.getByTestId('search-hit');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('link', { name: EMBED_TITLE })).toBeVisible();
  await expect(row.getByTestId('match-type')).toHaveText('语义命中');
});
