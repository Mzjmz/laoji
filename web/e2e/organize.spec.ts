/**
 * T42-06：P06 录入 → AI 整理 → 对比页逐段接受或保留原文 → 确认后条目更新。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。只在 Chromium 上跑。
 * POST /organize 在 MSW 起来之后加 x-organize-quota-base=fixture，剩余次数跟 fixtures 对齐并递减。
 * 不改 fe-b-chat.ts，不加可见文案。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const ACCEPTED_A = '分区裁剪要点';
const ACCEPTED_B = '广播小表要点';
const KEPT = '这段留在原文';
const NOTE = [
  `${ACCEPTED_A}\n把分区字段写进过滤条件。`,
  `${ACCEPTED_B}\n小表复制到每个节点。`,
  `${KEPT}\n确认时不勾选，不单独入库。`,
].join('\n\n');

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function quotaBadge(page: Page) {
  return page.locator('[data-page="P04"] [data-quota="organize_daily"]');
}

function remainingOf(text: string): number {
  const matched = text.match(/今日剩余\s*(\d+)\//);
  if (!matched?.[1]) throw new Error(`quota badge: ${text}`);
  return Number(matched[1]);
}

/** MSW 已启动后再包 fetch，头才会进知识库的 organize handler。 */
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

async function entryTitles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/entries?limit=50');
    const body = (await res.json()) as { items?: { title?: string }[] };
    return (body.items ?? []).map((item) => item.title ?? '');
  });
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

test('录入后整理，逐段接受或保留原文，确认入库且再次确认不重复写', async ({ page }) => {
  await loginOnboarded(page);
  await armOrganizeQuota(page);
  const badge = quotaBadge(page);
  await expect(badge).toBeVisible();
  const before = remainingOf(await badge.innerText());

  await page.getByTestId('open-drawer').click();
  await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
  await page.getByTestId('drawer-text').fill(NOTE);
  await page.getByTestId('drawer-category').selectOption({ label: '数据建模' });
  const pendingOrganize = organizeResponse(page);
  await page.getByTestId('organize').click();
  const organized = await pendingOrganize;
  expect(organized.ok()).toBe(true);
  expect(organized.request().headers()['x-organize-quota-base']).toBe('fixture');
  const organizedBody = (await organized.json()) as {
    quota_remaining?: number;
    items?: { title?: string }[];
  };
  expect(organizedBody.items?.map((item) => item.title)).toEqual([ACCEPTED_A, ACCEPTED_B, KEPT]);
  expect(organizedBody.quota_remaining).toBe(before - 1);
  expect(await entryTitles(page)).toEqual([SEEDED]);

  await expect(page.locator('[data-page="P06-compare"]')).toBeVisible();
  await expect(page.getByTestId('original')).toContainText(NOTE);
  await expect(page.getByTestId('organize-item')).toHaveCount(3);
  await expect(page.getByTestId('picked')).toHaveText('已选 3/3');
  await page.getByRole('checkbox', { name: '选择第 1 条' }).check();
  await page.getByRole('checkbox', { name: '选择第 2 条' }).check();
  await page.getByRole('checkbox', { name: '选择第 3 条' }).uncheck();
  await expect(page.getByTestId('picked')).toHaveText('已选 2/3');
  await expect(page.getByTestId('organize-item').nth(2)).toContainText(KEPT);

  const pendingConfirm = confirmResponse(page);
  await page.getByTestId('confirm-organize').click();
  const confirmed = await pendingConfirm;
  expect(confirmed.status()).toBe(201);
  const sent = confirmed.request().postDataJSON() as { items?: { title?: string }[] };
  expect(sent.items?.map((item) => item.title)).toEqual([ACCEPTED_A, ACCEPTED_B]);
  const saved = (await confirmed.json()) as { title?: string }[];
  expect(saved.map((item) => item.title)).toEqual([ACCEPTED_A, ACCEPTED_B]);
  await expect(page.getByRole('status')).toHaveText('已入库 2 条');
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: ACCEPTED_A })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: ACCEPTED_B })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: KEPT })).toHaveCount(0);
  await expect(page.getByTestId('entry-card').filter({ hasText: SEEDED })).toBeVisible();
  await expect(badge).toHaveText(new RegExp(`今日剩余 ${before - 1}/`));

  const again = await replayConfirm(page, confirmed);
  expect(again).toEqual({ status: 409, code: 'STATE_CONFLICT', reason: 'already_confirmed' });
  const titles = await entryTitles(page);
  expect(titles.filter((title) => title === ACCEPTED_A)).toHaveLength(1);
  expect(titles.filter((title) => title === ACCEPTED_B)).toHaveLength(1);
  expect(titles).not.toContain(KEPT);
  expect(titles).toContain(SEEDED);

  await page.reload();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: ACCEPTED_A })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: ACCEPTED_B })).toBeVisible();
  await expect(page.getByTestId('entry-card').filter({ hasText: KEPT })).toHaveCount(0);
  await expect(page.getByTestId('entry-card').filter({ hasText: SEEDED })).toBeVisible();
});

async function replayConfirm(page: Page, confirmed: Response) {
  const url = confirmed.url();
  const body = confirmed.request().postData() ?? '';
  return page.evaluate(
    async ({ url, body }) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const json = (await res.json()) as { code?: string; details?: { reason?: string } };
      return { status: res.status, code: json.code ?? '', reason: json.details?.reason ?? '' };
    },
    { url, body },
  );
}
