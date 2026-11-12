/** T49-06：上传/整理/问答余项。浏览器 MSW，Chromium。不改 handlers.ts。问答用 x-chat-*。不重复 T48-01/02/03。 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { t } from '@/lib/i18n';
import { openAskPanel } from './helpers/ask';
import { loginOnboarded } from './helpers/login';

const TOP5 = [
  { id: '10000000-0000-4000-8000-000000000001', title: '数据倾斜的处理' },
  { id: '10000000-0000-4000-8000-000000000002', title: 'Flink 检查点' },
  { id: '10000000-0000-4000-8000-000000000003', title: '星型模型' },
] as const;

const SEEDED = '星型模型和雪花模型的区别';
const PART_A = '小文件合并';
const PART_B = '动态分区';
const NOTE = `${PART_A}\n每天合并一次。\n\n${PART_B}\n按日期落盘。`;
const NON_KB = '非知识库内容';

/** 1440 低于知识库右栏断点 1600，问老己在主区底部折叠栏。上传和整理也停在这个宽度。 */
test.use({ viewport: { width: 1440, height: 1000 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
type ArmWindow = Window & { __laojiArm?: ArmRule[] };
type SseEvent = { event: string; data: unknown };
type Cited = { entry_id?: string; title?: string };

function watchPosts(page: Page, match: (url: URL, method: string) => boolean) {
  const hits: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (match(url, request.method())) hits.push(`${request.method()} ${url.pathname}`);
  });
  return hits;
}

async function entryField(page: Page, field: 'title' | 'id'): Promise<string[]> {
  return page.evaluate(async (key) => {
    const res = await fetch('/api/v1/entries?limit=50');
    const body = (await res.json()) as { items?: Record<string, string | undefined>[] };
    const values = (body.items ?? []).map((item) => item[key] ?? '');
    return key === 'id' ? values.filter(Boolean) : values;
  }, field);
}

function organizeResponse(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && /\/api\/v1\/organize(?:\?|$)/.test(response.url()),
  );
}

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    const w = window as ArmWindow;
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
    (window as ArmWindow).__laojiArm = next;
  }, rules);
}

async function installCitedEntries(page: Page) {
  await page.addInitScript(
    (rows: { id: string; title: string }[]) => {
      const now = new Date().toISOString();
      const spaceId = '10000000-0000-4000-8000-000000000010';
      const categoryId = '10000000-0000-4000-8000-000000000011';
      const entries = rows.map((row) => ({
        id: row.id,
        space_id: spaceId,
        category_id: categoryId,
        title: row.title,
        content_md: row.title,
        tags: [] as string[],
        difficulty: 'mid',
        status: 'active',
        source_type: 'manual',
        embedding_status: 'ready',
        version: 1,
        excerpt: row.title,
        created_at: now,
        updated_at: now,
      }));
      const space = {
        id: spaceId,
        name: '数据开发',
        type: 'role',
        role_key: 'data_dev',
        description: null,
        icon: null,
        is_system: false,
        entry_count: entries.length,
        updated_at: now,
      };
      const category = {
        id: categoryId,
        space_id: spaceId,
        parent_id: null,
        name: '数据建模',
        sort: 0,
        entry_count: entries.length,
      };
      localStorage.setItem(
        'laoji:mock:kb',
        JSON.stringify({
          seq: entries.length,
          spaces: [space],
          categories: [category],
          entries,
          organizeUsed: 0,
          organizeDay: '',
          organizeWarnLogged: false,
        }),
      );
    },
    TOP5.map((row) => ({ id: row.id, title: row.title })),
  );
}

function qaQuota(page: Page): Locator {
  return page.getByTestId('shell-quota').locator('[data-quota="qa_daily"]');
}

async function openAsk(page: Page) {
  await loginOnboarded(page);
  const panel = await openAskPanel(page);
  await expect(panel.getByRole('heading', { name: '问老己' })).toBeVisible();
  const scope = panel.getByRole('combobox', { name: '范围' });
  await expect(scope).toBeVisible();
  await scope.selectOption({ label: '当前空间' });
  await expect(scope).toHaveValue('space');
  return panel;
}

async function sendQuestion(panel: Locator, text: string): Promise<Response> {
  const page = panel.page();
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(response.url()),
    { timeout: 20_000 },
  );
  await panel.getByRole('textbox', { name: '继续追问…' }).fill(text);
  await panel.getByRole('button', { name: '发送' }).click();
  return pending;
}

async function sseText(response: Response) {
  // text/event-stream 的非 ASCII 会乱码。id、事件名、[n]、no_kb_hit 仍是 ASCII。汉字以气泡为准。
  return Buffer.from(await response.body()).toString('utf8');
}

function eventsOf(raw: string): SseEvent[] {
  const out: SseEvent[] = [];
  for (const block of raw.split('\n\n')) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (!data.length) continue;
    out.push({ event, data: JSON.parse(data.join('\n')) as unknown });
  }
  return out;
}

function payloadText(events: SseEvent[], event: string): string {
  return events
    .filter((item) => item.event === event)
    .map((item) => (item.data as { text?: string }).text ?? '')
    .join('');
}

function citationsOf(events: SseEvent[]): Cited[] {
  const hit = events.find((item) => item.event === 'citations');
  if (!hit) return [];
  return (hit.data as { citations?: Cited[] }).citations ?? [];
}

function doneNoKb(events: SseEvent[]): boolean {
  const done = [...events].reverse().find((item) => item.event === 'done');
  return (done?.data as { no_kb_hit?: boolean } | undefined)?.no_kb_hit === true;
}

function marksOf(text: string): number[] {
  return [...text.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
}

async function expectCited(panel: Locator, events: SseEvent[], owned: string[]) {
  const cites = citationsOf(events);
  expect(cites.length).toBeGreaterThanOrEqual(1);
  expect(cites.length).toBeLessThanOrEqual(5);
  expect(doneNoKb(events)).toBe(false);
  const delta = payloadText(events, 'delta');
  const marks = marksOf(delta);
  expect(marks.every((n) => n >= 1 && n <= cites.length)).toBe(true);
  const topIds = TOP5.map((row) => row.id);
  cites.forEach((cite, index) => {
    const n = index + 1;
    expect(cite.entry_id).toBeTruthy();
    expect(topIds).toContain(cite.entry_id);
    expect(owned).toContain(cite.entry_id);
    expect(marks).toContain(n);
    expect(delta).toContain(`${cite.title ?? ''}[${n}]`);
  });
  expect(cites.map((cite) => cite.entry_id)).toEqual(topIds);

  const bubble = panel.locator('article[data-role="assistant"]').last();
  await expect(bubble.locator('[data-copy-key="qa.non_kb_tag"]')).toHaveCount(0);
  await expect(bubble.locator('[data-cite-card]')).toHaveCount(cites.length);
  for (const [index, cite] of cites.entries()) {
    const n = index + 1;
    const title = TOP5.find((row) => row.id === cite.entry_id)?.title ?? '';
    const href = `/knowledge/entries/${cite.entry_id}`;
    await expect(bubble).toContainText(`${title}[${n}]`);
    const card = bubble.locator(`[data-cite-card="${n}"]`);
    await expect(card).toHaveAttribute('href', href);
    await expect(card).toContainText(title);
    await expect(bubble.locator(`[data-cite="${n}"]`)).toHaveAttribute('href', href);
  }
}

async function expectNoEvidence(panel: Locator, events: SseEvent[]) {
  expect(events.some((item) => item.event === 'citations')).toBe(false);
  expect(citationsOf(events)).toEqual([]);
  expect(doneNoKb(events)).toBe(true);
  expect(marksOf(payloadText(events, 'delta'))).toEqual([]);
  const bubble = panel.locator('article[data-role="assistant"]').last();
  await expect(bubble).toContainText(NON_KB);
  await expect(bubble.locator('[data-cite-card]')).toHaveCount(0);
  await expect(bubble.locator('[data-cite]')).toHaveCount(0);
}

async function expectDegraded(panel: Locator, events: SseEvent[]) {
  expect(events.some((item) => item.event === 'citations')).toBe(false);
  expect(doneNoKb(events)).toBe(true);
  expect(marksOf(payloadText(events, 'delta'))).toEqual([]);
  const bubble = panel.locator('article[data-role="assistant"]').last();
  await expect(bubble).toHaveAttribute('data-status', 'ok');
  await expect(bubble).toContainText(NON_KB);
  await expect(bubble.locator('[data-copy-key="qa.non_kb_tag"]')).toHaveText(t('qa.non_kb_tag'));
  await expect(bubble.locator('[data-cite-card]')).toHaveCount(0);
  await expect(bubble.locator('[data-cite]')).toHaveCount(0);
}

test('AC-05-2 上传 12MB PDF 提示 upload.too_large', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 't49-06-'));
  try {
    writeFileSync(join(dir, 'twelve-mb.pdf'), Buffer.alloc(12 * 1024 * 1024));
    await loginOnboarded(page);
    const posts = watchPosts(
      page,
      (url, method) => method === 'POST' && url.pathname === '/api/v1/files',
    );
    await page.getByRole('button', { name: '录入', exact: true }).click();
    await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
    await page.getByRole('tab', { name: '上传文件' }).click();
    await page.getByTestId('upload-input').setInputFiles(join(dir, 'twelve-mb.pdf'));
    const alert = page.locator('[data-copy-key="upload.too_large"]');
    await expect(alert).toHaveText(t('upload.too_large'));
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('uploaded')).toHaveCount(0);
    expect(posts).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-06-1 整理返回对比结果，确认前列表无新条目', async ({ page }) => {
  await loginOnboarded(page);
  expect(await entryField(page, 'title')).toEqual([SEEDED]);
  const writes = watchPosts(
    page,
    (url, method) =>
      method === 'POST' &&
      (url.pathname === '/api/v1/entries' ||
        /\/api\/v1\/organize\/[^/]+\/confirm$/.test(url.pathname)),
  );

  await page.getByRole('button', { name: '录入', exact: true }).click();
  await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
  await page.getByRole('textbox', { name: '写下或粘贴笔记' }).fill(NOTE);
  const pending = organizeResponse(page);
  const started = Date.now();
  await page.getByRole('button', { name: '提交 AI 整理' }).click();
  const organized = await pending;
  expect(organized.ok()).toBe(true);
  expect(Date.now() - started).toBeLessThanOrEqual(60_000);
  const body = (await organized.json()) as {
    original_text?: string;
    items?: { title?: string; content_md?: string }[];
  };
  expect(body.original_text).toBe(NOTE);
  expect(body.items?.map((item) => item.title)).toEqual([PART_A, PART_B]);
  expect(body.items?.map((item) => item.content_md)).toEqual([
    `${PART_A}\n每天合并一次。`,
    `${PART_B}\n按日期落盘。`,
  ]);

  await expect(page.locator('[data-page="P06-compare"]')).toBeVisible();
  await expect(page.locator('[data-page="P04"]')).toHaveCount(0);
  await expect(page.getByTestId('original')).toHaveText(NOTE);
  await expect(page.getByTestId('organize-item')).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: '第 1 条标题' })).toHaveValue(PART_A);
  await expect(page.getByRole('textbox', { name: '第 2 条标题' })).toHaveValue(PART_B);
  await expect(page.getByTestId('organize-item').nth(0)).toContainText('每天合并一次。');
  await expect(page.getByTestId('organize-item').nth(1)).toContainText('按日期落盘。');
  await expect(page.getByTestId('confirm-organize')).toHaveText('确认入库 2 条');
  expect(await entryField(page, 'title')).toEqual([SEEDED]);
  expect(writes).toEqual([]);

  await page.getByRole('button', { name: '返回编辑原文' }).click();
  await expect(page.locator('[data-page="P06-compare"]')).toHaveCount(0);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page.getByTestId('entry-card')).toHaveCount(1);
  await expect(page.getByTestId('entry-card')).toContainText(SEEDED);
  await expect(page.getByTestId('entry-list')).not.toContainText(PART_A);
  await expect(page.getByTestId('entry-list')).not.toContainText(PART_B);
  expect(await entryField(page, 'title')).toEqual([SEEDED]);
  expect(writes).toEqual([]);
});

test.describe('问老己引用', () => {
  test.beforeEach(async ({ page }) => {
    await installFetchArm(page);
    await installCitedEntries(page);
  });

  test('AC-08-6 mock 回答的引用逐条满足 §4.4 (a)(b)(c)', async ({ page }) => {
    expect(t('qa.non_kb_tag')).toBe(NON_KB);
    const panel = await openAsk(page);
    const owned = await entryField(page, 'id');
    expect(owned).toEqual(TOP5.map((row) => row.id));

    const cited = await sendQuestion(panel, '数据倾斜怎么办');
    expect(cited.ok()).toBe(true);
    expect(cited.headers()['content-type'] ?? '').toContain('text/event-stream');
    await expectCited(panel, eventsOf(await sseText(cited)), owned);

    await arm(page, [
      {
        urlIncludes: '/messages',
        method: 'POST',
        headers: { 'x-chat-hybrid': '0.34', 'x-chat-vector': '0.44' },
      },
    ]);
    const empty = await sendQuestion(panel, '一个没有依据的问题');
    expect(empty.ok()).toBe(true);
    await expectNoEvidence(panel, eventsOf(await sseText(empty)));
  });

  test('AC-08-9 无 [n] 或越界引用降级为 qa.non_kb_tag', async ({ page }) => {
    const panel = await openAsk(page);

    await arm(page, [
      {
        urlIncludes: '/messages',
        method: 'POST',
        headers: { 'x-chat-scenario': 'cite_invalid' },
      },
    ]);
    const missing = await sendQuestion(panel, '模型这次没有写编号');
    expect(missing.ok()).toBe(true);
    await expectDegraded(panel, eventsOf(await sseText(missing)));

    await arm(page, [
      { urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-scenario': 'cite_oob' } },
    ]);
    const oob = await sendQuestion(panel, '模型这次写了越界编号');
    expect(oob.ok()).toBe(true);
    const events = eventsOf(await sseText(oob));
    await expectDegraded(panel, events);
    expect(payloadText(events, 'delta')).not.toContain('[9]');
    await expect(qaQuota(page)).toContainText('今日剩余 48/50');
  });
});
