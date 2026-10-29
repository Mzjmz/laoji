/**
 * T48-06：导出 zip 的路径与 front matter，以及设置页跨过上海 0 点已用归零。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。
 * zip 在下载之后用 Node 的 zlib 与 Buffer 解开，不装包。
 * page.clock 只改页面时间。额度请求带上 x-client-now，mock 按这个时间过日界。
 */
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type Download, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
/** UTC 16:00 是 Asia/Shanghai 的 0 点。 */
const BEFORE_RESET = '2026-10-23T15:00:00.000Z';
const AFTER_RESET = '2026-10-23T16:00:01.000Z';

const LIMIT = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
} as const;

const VISIBLE = Object.keys(LIMIT) as (keyof typeof LIMIT)[];

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
type SpaceSeed = { name: string; category: string; titles: string[] };
type Seeded = {
  space: string;
  category: string;
  title: string;
  id: string;
  created_at: string;
  updated_at: string;
  tag: string;
  question: string;
  point: string;
  content: string;
};

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function yamlFront(md: string): { head: string; body: string } | null {
  const matched = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (matched?.[1] === undefined || matched[2] === undefined) return null;
  return { head: matched[1], body: matched[2] };
}

/** 读 central directory。method 0 直接取原文，method 8 用 inflateRaw。 */
function unzip(buf: Buffer): Map<string, string> {
  let eocd = -1;
  const min = Math.max(0, buf.length - (22 + 0xffff));
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('no eocd');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + localNameLen + localExtra;
    const compressed = buf.subarray(dataOff, dataOff + compSize);
    const raw = method === 0 ? Buffer.from(compressed) : Buffer.from(inflateRawSync(compressed));
    out.set(name, raw.toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function installFetchArm(page: Page, stampQuota: boolean) {
  await page.addInitScript((stamp) => {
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
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const hit = (w.__laojiArm ?? []).find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (hit) {
        for (const [key, value] of Object.entries(hit.headers)) headers.set(key, value);
      }
      if (stamp && method === 'GET' && url.includes('/api/v1/quota')) {
        headers.set('x-client-now', String(Date.now()));
      }
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  }, stampQuota);
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    (window as Window & { __laojiArm?: ArmRule[] }).__laojiArm = next;
  }, rules);
}

async function seedSpaces(page: Page, spaces: SpaceSeed[]): Promise<Seeded[]> {
  return page.evaluate(async (input) => {
    const existing = (await fetch('/api/v1/spaces').then((res) => res.json())) as {
      id?: string;
      name?: string;
      is_system?: boolean;
    }[];
    for (const space of existing) {
      if (!space.id || space.is_system) continue;
      const removed = await fetch(`/api/v1/spaces/${space.id}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm_name: space.name }),
      });
      if (!removed.ok) throw new Error(`delete space ${removed.status}`);
    }
    const rows: {
      space: string;
      category: string;
      title: string;
      id: string;
      created_at: string;
      updated_at: string;
      tag: string;
      question: string;
      point: string;
      content: string;
    }[] = [];
    for (const space of input) {
      const created = await fetch('/api/v1/spaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: space.name, type: 'custom' }),
      });
      if (!created.ok) throw new Error(`space ${created.status}`);
      const sp = (await created.json()) as { id?: string };
      if (!sp.id) throw new Error('space id');
      const catRes = await fetch(`/api/v1/spaces/${sp.id}/categories`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: space.category }),
      });
      if (!catRes.ok) throw new Error(`category ${catRes.status}`);
      const cat = (await catRes.json()) as { id?: string };
      if (!cat.id) throw new Error('category id');
      for (const title of space.titles) {
        const tag = `标签${title}`;
        const question = `问${title}`;
        const point = `要点${title}`;
        const content = `正文${title}`;
        const entryRes = await fetch('/api/v1/entries', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            space_id: sp.id,
            category_id: cat.id,
            title,
            question,
            key_points: [point],
            content_md: content,
            tags: [tag],
            difficulty: 'junior',
            source_type: 'manual',
            status: 'active',
          }),
        });
        if (!entryRes.ok) throw new Error(`entry ${entryRes.status}`);
        const entry = (await entryRes.json()) as {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        if (!entry.id || !entry.created_at || !entry.updated_at) throw new Error('entry fields');
        rows.push({
          space: space.name,
          category: space.category,
          title,
          id: entry.id,
          created_at: entry.created_at,
          updated_at: entry.updated_at,
          tag,
          question,
          point,
          content,
        });
      }
    }
    return rows;
  }, spaces);
}

async function openExport(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '数据导出' }).click();
  await expect(page.getByRole('heading', { name: '数据导出' })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出' })).toBeEnabled();
}

function isJobGet(response: Response) {
  if (response.request().method() !== 'GET') return false;
  return /^\/api\/v1\/exports\/[^/]+$/.test(new URL(response.url()).pathname);
}

function nextDownload(page: Page): Promise<Download> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timeout')), 15_000);
    const take = (download: Download) => {
      clearTimeout(timer);
      resolve(download);
    };
    page.on('download', take);
    page.once('popup', (popup) => popup.on('download', take));
  });
}

async function downloadZip(page: Page): Promise<Buffer> {
  await arm(page, [
    {
      urlIncludes: '/api/v1/exports',
      method: 'POST',
      headers: { 'x-mock-scenario': 'export_pack' },
    },
    {
      urlIncludes: '/api/v1/exports/',
      method: 'GET',
      headers: { 'x-mock-scenario': 'export_pack' },
    },
  ]);
  const posted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/exports',
  );
  const succeeded = page.waitForResponse(
    (response) => isJobGet(response) && response.headers()['x-export-status'] === 'succeeded',
  );
  await page.getByRole('button', { name: '导出' }).click();
  const created = await posted;
  expect(created.status()).toBe(202);
  expect(created.request().postDataJSON()).toEqual({ scope: 'all' });
  const done = await succeeded;
  expect(done.ok()).toBe(true);
  const job = (await done.json()) as { status?: string; download_url?: string };
  expect(job.status).toBe('succeeded');
  expect(job.download_url ?? '').toMatch(/\/api\/v1\/exports\/[^/]+\/file$/);
  const href = job.download_url ?? '';
  await expect(page.getByRole('link', { name: '下载' })).toBeVisible();
  const fetched = await page.evaluate(async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`zip ${res.status}`);
    return Array.from(new Uint8Array(await res.arrayBuffer()));
  }, href);
  await page.context().route('**/api/v1/exports/*/file', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/zip',
      headers: { 'content-disposition': 'attachment; filename="export.zip"' },
      body: Buffer.from(fetched),
    }),
  );
  const pending = nextDownload(page);
  await page.getByRole('link', { name: '下载' }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  const saved = await file.path();
  expect(saved).toBeTruthy();
  const buf = await readFile(saved!);
  expect(Buffer.compare(buf, Buffer.from(fetched))).toBe(0);
  return buf;
}

test('AC-14-1 两个空间共 10 条，下载的 zip 内是空间/分类/标题.md 且带 front matter', async ({
  page,
}) => {
  await installFetchArm(page, false);
  await loginOnboarded(page);
  const rows = await seedSpaces(page, [
    { name: '空间甲', category: '分类甲', titles: ['甲1', '甲2', '甲3', '甲4', '甲5'] },
    { name: '空间乙', category: '分类乙', titles: ['乙1', '乙2', '乙3', '乙4', '乙5'] },
  ]);
  expect(rows).toHaveLength(10);
  await openExport(page);
  const files = unzip(await downloadZip(page));
  expect([...files.keys()].sort()).toEqual(
    rows.map((row) => `${row.space}/${row.category}/${row.title}.md`).sort(),
  );
  expect(files.size).toBe(10);
  for (const row of rows) {
    const text = files.get(`${row.space}/${row.category}/${row.title}.md`);
    const part = text ? yamlFront(text) : null;
    expect(part).not.toBeNull();
    expect(part!.head).toContain(row.id);
    expect(part!.head).toContain(row.tag);
    expect(part!.head).toContain('junior');
    expect(part!.head).toContain('manual');
    expect(part!.head).toContain(row.created_at);
    expect(part!.head).toContain(row.updated_at);
    expect(part!.body).toContain(row.question);
    expect(part!.body).toContain(row.point);
    expect(part!.body).toContain(row.content);
  }
});

test('AC-14-2 标题含「/」时 zip 文件名用「_」，正文仍保留「/」', async ({ page }) => {
  await installFetchArm(page, false);
  await loginOnboarded(page);
  const rows = await seedSpaces(page, [
    { name: '算法笔记', category: '算法', titles: ['二分/查找'] },
  ]);
  expect(rows).toHaveLength(1);
  await openExport(page);
  const files = unzip(await downloadZip(page));
  expect([...files.keys()]).toHaveLength(1);
  const name = [...files.keys()][0] ?? '';
  const parts = name.split('/');
  expect(parts).toHaveLength(3);
  expect(parts[0]).toBe('算法笔记');
  expect(parts[1]).toBe('算法');
  expect(parts[2]).toBe('二分_查找.md');
  expect(parts[2]).not.toContain('/');
  const text = files.get(name) ?? '';
  expect(text).toContain('二分/查找');
  expect(yamlFront(text)?.body).toContain('二分/查找');
});

test('AC-16-3 page.clock 跨过 Asia/Shanghai 0 点后设置页已用归零', async ({ page }) => {
  await installFetchArm(page, true);
  await page.clock.install({ time: new Date(BEFORE_RESET) });
  await loginOnboarded(page);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  const card = page.getByRole('region', { name: '今日剩余额度' });
  await expect(card.getByTestId('quota-reset')).toContainText('0 点（北京时间）');
  for (const key of VISIBLE) {
    const row = card.locator(`[data-quota-row="${key}"]`);
    await expect(row).toHaveAttribute('data-used', '3');
    await expect(row).toContainText('已用 3');
  }
  await expect(card.locator('[data-quota-row="export_daily"]')).toHaveCount(0);

  await page.clock.setSystemTime(AFTER_RESET);
  const refetch = page.waitForResponse((response) => {
    if (response.request().method() !== 'GET') return false;
    return new URL(response.url()).pathname === '/api/v1/quota';
  });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  const again = await refetch;
  expect(again.ok()).toBe(true);
  const clientNow = Number(again.request().headers()['x-client-now']);
  expect(clientNow).toBeGreaterThanOrEqual(Date.parse('2026-10-23T16:00:00.000Z'));
  expect(clientNow).toBeLessThan(Date.parse('2026-10-23T17:00:00.000Z'));
  const body = (await again.json()) as { date?: string; items?: { key?: string; used?: number }[] };
  expect(body.date).toBe('2026-10-24');
  for (const key of VISIBLE) {
    expect(body.items?.find((item) => item.key === key)?.used).toBe(0);
    const row = card.locator(`[data-quota-row="${key}"]`);
    await expect(row).toHaveAttribute('data-used', '0');
    await expect(row).toHaveAttribute('data-reserved', '0');
    await expect(row).toContainText('已用 0');
    await expect(row).toContainText('预留 0');
    await expect(row).toContainText(`${LIMIT[key]} / ${LIMIT[key]} 剩余`);
  }
  await expect(card.locator('[data-quota-row="export_daily"]')).toHaveCount(0);
});
