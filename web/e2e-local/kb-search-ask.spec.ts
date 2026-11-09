/** T81-05：登录后建条目、检索、问答、整理。模型只打本机夹具。不拦截 /api/v1。 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { loadIsolatedGate } from './isolated-env';

const LABEL = '合成结果，只验证接线';
const TITLE = 'T8105-整理接线';
const NEEDLE = 'T8105KW';
const QA = ['qa_daily', 'organize_daily', 'jobprep_daily'] as const;
const REST = ['questions_daily', 'ppt_daily', 'export_daily'] as const;
const KEYS = [...QA, ...REST] as const;
const ORIGIN = loadIsolatedGate().apiUrl;
type Snap = Record<string, { used: number; reserved: number }>;
type Log = Record<string, number | string>;
type Hit = { total?: number; mode_used?: string; items?: { entry?: { id?: string } }[] };
type Out = { confirmed?: boolean; items?: { content_md?: string }[] };

function svc(): SupabaseClient {
  const url = process.env.SUPABASE_URL ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  if (url !== ORIGIN || !service || !anon) throw new Error('local supabase env missing');
  return createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
}
function emailClaim(token: string) {
  const part = token.split('.')[1] ?? '';
  const body = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { email?: unknown };
  return typeof body.email === 'string' && body.email.length > 0;
}
function isPost(res: Response, path: RegExp) {
  return res.request().method() === 'POST' && path.test(new URL(res.url()).pathname);
}
function waitPost(page: Page, path: RegExp) {
  return page.waitForResponse((res) => isPost(res, path));
}
async function adopt(page: Page, refreshToken: string) {
  await page.goto('/login');
  const status = await page.evaluate(async (token) => {
    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: token }),
    });
    return res.status;
  }, refreshToken);
  expect(status).toBe(200);
}
async function place(page: Page) {
  const drawer = page.locator('[data-page="P06-drawer"]');
  await drawer.getByTestId('drawer-space').selectOption({ label: '数据开发' });
  const category = drawer.getByTestId('drawer-category');
  await expect(category.locator('option', { hasText: 'SQL' })).toHaveCount(1);
  await category.selectOption({ label: 'SQL' });
}
async function roleSpace(page: Page) {
  await page.getByTestId('space-item').filter({ hasText: '数据开发' }).click();
  await expect(page.locator('[data-page="P04"] h1')).toContainText('数据开发');
}
/** 水合前点击不会记入已选，重试到勾上再提交。 */
async function onboard(page: Page) {
  await expect(page).toHaveURL(/\/onboarding$/);
  const role = page.getByRole('checkbox', { name: /^数据开发/ });
  await expect(role).toBeVisible();
  await expect(async () => {
    if ((await role.getAttribute('aria-checked')) !== 'true') await role.click({ timeout: 3_000 });
    await expect(role).toBeChecked({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  const confirm = page.getByTestId('onboarding-confirm');
  await expect(confirm).toBeEnabled();
  await expect(confirm).toHaveText('进入知识库 · 已选 1 个');
  const pending = waitPost(page, /^\/api\/v1\/me\/onboarding$/);
  await confirm.click();
  const done = await pending;
  expect(done.ok(), `onboarding ${done.status()}`).toBe(true);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  return done.status();
}
async function saveEntry(page: Page, title: string) {
  await page.getByTestId('open-drawer').click();
  await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
  await place(page);
  await page.getByTestId('drawer-title').fill(title);
  await page.getByTestId('drawer-text').fill(`${title}\n${NEEDLE}`);
  const pending = waitPost(page, /^\/api\/v1\/entries$/);
  await page.getByTestId('direct-save').click();
  expect((await pending).status(), `create ${title}`).toBe(201);
  await expect(page.getByTestId('entry-card').filter({ hasText: title })).toBeVisible();
}
async function quota(page: Page): Promise<Snap> {
  await page.goto('/settings');
  const snap: Snap = {};
  for (const key of KEYS) {
    const row = page.locator(`[data-quota-row="${key}"]`);
    await expect(row).toBeVisible();
    snap[key] = {
      used: Number(await row.getAttribute('data-used')),
      reserved: Number(await row.getAttribute('data-reserved')),
    };
  }
  return snap;
}

// prettier-ignore
test('检索、问答、整理走真库，模型只打本机夹具', async ({ page }) => {
  const log: Log = {}; const db = svc(); const anon = process.env.SUPABASE_ANON_KEY ?? '';
  const email = `t8105.${crypto.randomUUID()}@example.com`;
  const password = `Pw-${crypto.randomUUID()}`;
  let userId = '';
  try {
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
    userId = created.data.user.id;
    const profile = await db.from('profile').insert({
      id: userId, email, status: 'active', onboarded: false,
      agreed_terms_version: '2026-10-v1', agreed_at: new Date().toISOString(),
    });
    if (profile.error) throw new Error(`profile ${profile.error.code}`);
    const client = createClient(ORIGIN, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await client.auth.signInWithPassword({ email, password });
    if (signed.error || !signed.data.session) throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
    expect(emailClaim(signed.data.session.access_token)).toBe(true);
    await adopt(page, signed.data.session.refresh_token);
    await page.goto('/knowledge');
    await expect(page.locator('[data-page="P03"]')).toBeVisible();
    log.onboarding = await onboard(page);
    const before = await quota(page);
    log.qaBefore = before.qa_daily?.used ?? -1; log.organizeBefore = before.organize_daily?.used ?? -1;
    for (const key of KEYS) expect(before[key]?.reserved).toBe(0);
    await page.goto('/knowledge'); await expect(page.locator('[data-page="P04"]')).toBeVisible();
    await roleSpace(page);
    for (const title of ['T8105-条目甲', 'T8105-条目乙', 'T8105-条目丙']) await saveEntry(page, title);

    await page.getByTestId('to-search').click();
    await expect(page.locator('[data-page="P07"]')).toBeVisible();
    await page.getByTestId('search-mode').selectOption('keyword');
    const pendingSearch = page.waitForResponse(async (res) => {
      if (!isPost(res, /^\/api\/v1\/search$/)) return false;
      const data = res.request().postDataJSON() as { mode?: string; query?: string };
      return data.mode === 'keyword' && data.query === NEEDLE;
    });
    await page.getByTestId('search-input').fill(NEEDLE);
    await page.getByTestId('search-submit').click();
    const searched = await pendingSearch;
    log.search = searched.status(); expect(searched.status()).toBe(200);
    const body = (await searched.json()) as Hit;
    const ids = (body.items ?? []).flatMap((hit) => (hit.entry?.id ? [hit.entry.id] : []));
    log.searchHits = ids.length;
    expect(body.mode_used).toBe('keyword'); expect(body.total).toBe(3); expect(ids).toHaveLength(3);
    await expect(page.getByTestId('search-summary')).toHaveText('共 3 条 · 关键词检索');
    await expect(page.getByTestId('search-hit')).toHaveCount(3);
    const hits = await db.from('entry').select('id,user_id').in('id', ids);
    if (hits.error) throw new Error(`entry ${hits.error.code}`);
    expect(hits.data).toHaveLength(3); expect(hits.data?.every((row) => row.user_id === userId)).toBe(true);

    await page.goto('/knowledge');
    const panel = page.locator('[data-page="P08"]');
    await expect(panel.getByRole('heading', { name: '问老己' })).toBeVisible();
    await panel.getByRole('combobox', { name: '范围' }).selectOption({ label: '全部空间' });
    const pendingAsk = waitPost(page, /^\/api\/v1\/conversations\/[^/]+\/messages$/);
    await panel.getByRole('textbox', { name: '继续追问…' }).fill('T8105 这三条笔记写了什么');
    await panel.getByRole('button', { name: '发送' }).click();
    const asked = await pendingAsk;
    log.ask = asked.status(); expect(asked.status()).toBe(200);
    expect(asked.headers()['content-type'] ?? '').toContain('text/event-stream');
    await expect(panel.locator('article[data-role="assistant"]')).toContainText(LABEL);

    await page.getByTestId('open-drawer').click();
    await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
    await place(page);
    await page.getByTestId('drawer-text').fill('T8105 待整理笔记');
    const pendingOrg = waitPost(page, /^\/api\/v1\/organize$/);
    await page.getByTestId('organize').click();
    const organized = await pendingOrg;
    log.organize = organized.status(); expect(organized.ok()).toBe(true);
    await expect(page.locator('[data-page="P06-compare"]')).toContainText(LABEL);
    await expect(page.getByRole('textbox', { name: '第 1 条标题' })).toHaveValue(TITLE);
    const pendingConfirm = waitPost(page, /^\/api\/v1\/organize\/[^/]+\/confirm$/);
    await page.getByTestId('confirm-organize').click();
    const confirmed = await pendingConfirm;
    log.confirm = confirmed.status(); expect(confirmed.status()).toBe(201);
    await roleSpace(page);
    await expect(page.getByTestId('entry-card').filter({ hasText: TITLE })).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('entry-card').filter({ hasText: TITLE })).toBeVisible();
    await expect(page.getByTestId('entry-card').filter({ hasText: 'T8105-条目甲' })).toBeVisible();
    await expect(page.locator('[data-page="P08"] article[data-role="assistant"]')).toContainText(LABEL);

    const after = await quota(page);
    log.qaAfter = after.qa_daily?.used ?? -1; log.organizeAfter = after.organize_daily?.used ?? -1;
    expect(after.qa_daily?.used).toBe((before.qa_daily?.used ?? 0) + 1);
    expect(after.organize_daily?.used).toBe((before.organize_daily?.used ?? 0) + 1);
    for (const key of KEYS) {
      expect(after[key]?.reserved).toBe(0);
      if (key !== 'qa_daily' && key !== 'organize_daily') expect(after[key]?.used).toBe(before[key]?.used);
    }
    const messages = await db.from('message').select('role,status,content').eq('user_id', userId);
    if (messages.error) throw new Error(`message ${messages.error.code}`);
    const assistants = (messages.data ?? []).filter((row) => row.role === 'assistant');
    log.assistantRows = assistants.length;
    expect(assistants).toMatchObject([{ role: 'assistant', status: 'ok', content: LABEL }]);
    const tasks = await db.from('ai_task').select('status,output').eq('user_id', userId);
    if (tasks.error) throw new Error(`ai_task ${tasks.error.code}`);
    log.taskRows = tasks.data?.length ?? 0; const output = tasks.data?.[0]?.output as Out;
    expect(tasks.data?.[0]?.status).toBe('succeeded'); expect(output?.confirmed).toBe(true);
    expect(output?.items?.[0]?.content_md).toBe(LABEL);
    const entries = await db.from('entry').select('id', { count: 'exact', head: true }).eq('user_id', userId).is('deleted_at', null);
    if (entries.error) throw new Error(`entry count ${entries.error.code}`);
    log.entryRows = entries.count ?? -1; expect(entries.count).toBe(4);
    const usage = await db.from('quota_usage').select('key,used,reserved').eq('user_id', userId);
    if (usage.error) throw new Error(`quota ${usage.error.code}`);
    for (const row of usage.data ?? []) { expect(row.reserved).toBe(0); expect(row.used).toBe(after[row.key]?.used); }
    const fixtureOrigin = process.env.T81_FIXTURE_ORIGIN ?? '';
    expect(new URL(fixtureOrigin).hostname).toBe('127.0.0.1');
    const health = await page.request.get(`${fixtureOrigin}/health`);
    const counts = (await health.json()) as { chat?: number; embed?: number; foreign?: number };
    Object.assign(log, {
      fixture: health.status(), fixtureChat: counts.chat ?? -1,
      fixtureEmbed: counts.embed ?? -1, fixtureForeign: counts.foreign ?? -1,
    });
    expect(health.status()).toBe(200); expect(counts.chat).toBeGreaterThanOrEqual(2);
    expect(counts.embed).toBeGreaterThanOrEqual(5); expect(counts.foreign).toBe(0);
  } finally {
    const removed: string[] = [];
    const drop = async (id: string) => {
      const deleted = await db.auth.admin.deleteUser(id);
      if (!deleted.error) removed.push(id);
    };
    if (userId) await drop(userId);
    const listed = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
    for (const user of listed.data.users ?? []) {
      if (user.email?.startsWith('t8105.') && user.id !== userId) await drop(user.id);
    }
    const again = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
    log.cleanedUsers = removed.length;
    log.leftoverUsers = (again.data.users ?? []).filter((user) => user.email?.startsWith('t8105.')).length;
    console.log(`T81-05 ${JSON.stringify(log)}`);
    expect(log.leftoverUsers).toBe(0);
  }
});
