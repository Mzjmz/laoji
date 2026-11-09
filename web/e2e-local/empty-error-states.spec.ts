/** T82-02：跳过引导后的空态与常见错误态。真库，模型只打本机夹具。不拦截 /api/v1。 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { COPY } from '@/lib/generated/error-map';
import { loadIsolatedGate } from './isolated-env';

const ORIGIN = loadIsolatedGate().apiUrl;
const LABEL = '合成结果，只验证接线';
const PREFIX = 't8202-';
const MISS = 't8202-nomatch';
const EMPTY_TITLE = '当前分类还没有条目';

type Log = Record<string, number | string | boolean>;
type SpaceRow = { name: string; type: string; is_system: boolean; deleted_at: string | null };
type Usage = { key: string; used: number; reserved: number };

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
  return typeof body.email === 'string' && body.email.startsWith(PREFIX);
}

function isPost(res: Response, path: RegExp) {
  return res.request().method() === 'POST' && path.test(new URL(res.url()).pathname);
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

async function signIn(email: string, password: string) {
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  const client = createClient(ORIGIN, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session) throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
  expect(emailClaim(signed.data.session.access_token)).toBe(true);
  return signed.data.session.refresh_token;
}

/** AC-03-2：读书空间还在，P04 是 S5。space.empty 是零空间的 S4，跳过后不出现。 */
async function expectReadingEmpty(page: Page) {
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect(page).toHaveURL(/\/knowledge/);
  await expect(page).not.toHaveURL(/\/onboarding/);
  const items = page.getByTestId('space-item');
  await expect(items).toHaveCount(1);
  await expect(items).toContainText('读书');
  await expect(items).toContainText('系统空间');
  await expect(page.locator('[data-page="P04"] h1')).toContainText('读书');
  await expect(page.locator('[data-cell="S5"]')).toBeVisible();
  await expect(page.locator('[data-cell="S5"]')).toContainText(EMPTY_TITLE);
  await expect(page.locator('[data-copy-key="space.empty"]')).toHaveCount(0);
  await expect(page.getByText(COPY['space.empty'])).toHaveCount(0);
  await expect(page.getByTestId('entry-card')).toHaveCount(0);
  await expect(page.getByTestId('onboarding-skip')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '嗨，先选一下你的目标岗位' })).toHaveCount(0);
}

async function skip(page: Page) {
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  const button = page.getByTestId('onboarding-skip');
  await expect(button).toBeEnabled();
  const seen: { roles: unknown; spaces: { name?: string; type?: string; is_system?: boolean }[] } = {
    roles: null,
    spaces: [],
  };
  await expect(async () => {
    if (!page.url().includes('/onboarding')) return;
    const pending = page.waitForResponse((res) => isPost(res, /^\/api\/v1\/me\/onboarding$/), {
      timeout: 5_000,
    });
    await button.click({ timeout: 3_000 });
    const done = await pending;
    expect(done.ok(), `onboarding ${done.status()}`).toBe(true);
    seen.roles = (done.request().postDataJSON() as { roles?: unknown }).roles;
    seen.spaces = (await done.json()) as typeof seen.spaces;
  }).toPass({ timeout: 25_000 });
  expect(seen.roles).toEqual([]);
  expect(seen.spaces.map((row) => row.name)).toEqual(['读书']);
  expect(seen.spaces.map((row) => row.type)).toEqual(['reading']);
  expect(seen.spaces.map((row) => row.is_system)).toEqual([true]);
  await expectReadingEmpty(page);
}

async function logout(page: Page) {
  await page.goto('/settings');
  await page.getByTestId('settings-logout').click();
  await expect(page.getByTestId('settings-logout-confirm')).toBeVisible();
  await page.getByTestId('settings-logout-confirm').click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
}

async function quota(page: Page, key: string) {
  await page.goto('/settings');
  const row = page.locator(`[data-quota-row="${key}"]`);
  await expect(row).toBeVisible();
  return {
    used: Number(await row.getAttribute('data-used')),
    reserved: Number(await row.getAttribute('data-reserved')),
  };
}

async function usageOf(db: SupabaseClient, userId: string): Promise<Usage[]> {
  const usage = await db.from('quota_usage').select('key,used,reserved').eq('user_id', userId);
  if (usage.error) throw new Error(`quota ${usage.error.code ?? 'read'}`);
  return (usage.data ?? []).map((row) => ({
    key: String(row.key),
    used: Number(row.used ?? 0),
    reserved: Number(row.reserved ?? 0),
  }));
}

function used(rows: Usage[], key: string) {
  return rows.filter((row) => row.key === key).reduce((total, row) => total + row.used, 0);
}

async function spacesOf(db: SupabaseClient, userId: string): Promise<SpaceRow[]> {
  const spaces = await db
    .from('space')
    .select('name,type,is_system,deleted_at')
    .eq('user_id', userId);
  if (spaces.error) throw new Error(`space ${spaces.error.code ?? 'read'}`);
  return (spaces.data ?? []) as SpaceRow[];
}

async function postExport(page: Page) {
  return page.evaluate(async () => {
    const refreshed = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const session = (await refreshed.json()) as { access_token?: string };
    const token = session.access_token ?? '';
    if (refreshed.status !== 200 || !token) return { status: refreshed.status, code: 'REFRESH_FAILED' };
    const res = await fetch('/api/v1/exports', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ scope: 'all' }),
    });
    const body = (await res.json()) as { code?: unknown };
    return { status: res.status, code: typeof body.code === 'string' ? body.code : '' };
  });
}

async function sweep(db: SupabaseClient, userId: string) {
  const removed: string[] = [];
  const drop = async (id: string) => {
    const deleted = await db.auth.admin.deleteUser(id);
    if (!deleted.error) removed.push(id);
  };
  if (userId) await drop(userId);
  for (let pageNo = 1; pageNo <= 10; pageNo += 1) {
    const listed = await db.auth.admin.listUsers({ page: pageNo, perPage: 200 });
    if (listed.error) throw new Error('list users failed');
    for (const user of listed.data.users) {
      const email = user.email?.toLowerCase() ?? '';
      if (email.startsWith(PREFIX) && email.endsWith('@example.test') && user.id !== userId) {
        await drop(user.id);
      }
    }
    if (listed.data.users.length < 200) break;
  }
  const again = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  const leftover = (again.data.users ?? []).filter((user) => {
    const email = user.email?.toLowerCase() ?? '';
    return email.startsWith(PREFIX) && email.endsWith('@example.test');
  }).length;
  return { cleanedUsers: removed.length, leftoverUsers: leftover, storage: 0 };
}

test('AC-03-2 AC-07-3 AC-14-3 AC-08-2 跳过引导后空态与常见错误态走真库', async ({ page }, info) => {
  const log: Log = {};
  const db = svc();
  const email = `${PREFIX}${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}@example.test`;
  const password = `Pw-${crypto.randomUUID()}`;
  let userId = '';
  try {
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
    userId = created.data.user.id;
    const profile = await db.from('profile').insert({
      id: userId,
      email,
      status: 'active',
      onboarded: false,
      agreed_terms_version: '2026-10-v1',
      agreed_at: new Date().toISOString(),
    });
    if (profile.error) throw new Error(`profile ${profile.error.code ?? 'insert'}`);

    await adopt(page, await signIn(email, password));
    await page.goto('/knowledge');
    await skip(page);
    const live = (await spacesOf(db, userId)).filter((row) => row.deleted_at === null);
    log.readingSpaces = live.filter((row) => row.type === 'reading' && row.is_system).length;
    log.otherSpaces = live.filter((row) => row.type !== 'reading').length;
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ name: '读书', type: 'reading', is_system: true });
    const categories = await db
      .from('category')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('deleted_at', null);
    if (categories.error) throw new Error(`category ${categories.error.code ?? 'read'}`);
    log.categories = categories.count ?? -1;
    expect(categories.count).toBe(0);
    const onboarded = await db.from('profile').select('onboarded,target_roles').eq('id', userId).single();
    if (onboarded.error) throw new Error(`profile ${onboarded.error.code ?? 'read'}`);
    expect(onboarded.data.onboarded).toBe(true);
    expect(onboarded.data.target_roles ?? []).toEqual([]);

    await logout(page);
    await adopt(page, await signIn(email, password));
    await page.goto('/knowledge');
    await expectReadingEmpty(page);
    log.relogin = true;

    await page.getByTestId('to-search').click();
    await expect(page.locator('[data-page="P07"]')).toBeVisible();
    await page.getByTestId('search-mode').selectOption('keyword');
    const pendingSearch = page.waitForResponse(async (res) => {
      if (!isPost(res, /^\/api\/v1\/search$/)) return false;
      const data = res.request().postDataJSON() as { mode?: string; query?: string };
      return data.mode === 'keyword' && data.query === MISS;
    });
    await page.getByTestId('search-input').fill(MISS);
    await page.getByTestId('search-submit').click();
    const searched = await pendingSearch;
    log.search = searched.status();
    expect(searched.status()).toBe(200);
    const hits = (await searched.json()) as { total?: number; mode_used?: string; items?: unknown[] };
    log.searchHits = hits.items?.length ?? -1;
    expect(hits.mode_used).toBe('keyword');
    expect(hits.total).toBe(0);
    expect(hits.items ?? []).toHaveLength(0);
    const empty = COPY['search.empty'].replaceAll('{q}', MISS);
    await expect(page.locator('[data-cell="S9"]')).toBeVisible();
    await expect(page.locator('[data-cell="S9"] [data-pose="notfound"]')).toBeVisible();
    await expect(page.getByText(empty)).toBeVisible();
    await expect(page.getByTestId('ask-ai')).toHaveText('去问 AI');
    await expect(page.getByTestId('ask-ai')).toHaveAttribute('href', `/chat?q=${encodeURIComponent(MISS)}`);
    await expect(page.getByTestId('search-hit')).toHaveCount(0);

    const exportBefore = await quota(page, 'export_daily');
    const exportDbBefore = used(await usageOf(db, userId), 'export_daily');
    log.exportBefore = exportBefore.used;
    expect(exportBefore.reserved).toBe(0);
    expect(exportDbBefore).toBe(exportBefore.used);
    await page.goto('/settings/export');
    const panel = page.getByRole('region', { name: '数据导出' });
    const note = panel.locator('[data-copy-key="export.empty"]');
    await expect(note).toBeVisible();
    await expect(note).toHaveText(COPY['export.empty']);
    await expect(panel.getByRole('button', { name: '导出' })).toBeDisabled();
    const posted = await postExport(page);
    log.exportPost = posted.status;
    log.exportCode = posted.code;
    expect(posted).toEqual({ status: 422, code: 'EXPORT_EMPTY' });
    const jobs = await db.from('export_job').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    if (jobs.error) throw new Error(`export_job ${jobs.error.code ?? 'read'}`);
    log.exportJobs = jobs.count ?? -1;
    expect(jobs.count).toBe(0);
    const exportAfter = await quota(page, 'export_daily');
    const exportDbAfter = used(await usageOf(db, userId), 'export_daily');
    log.exportAfter = exportAfter.used;
    expect(exportAfter).toEqual(exportBefore);
    expect(exportDbAfter).toBe(exportDbBefore);

    const qaBefore = await quota(page, 'qa_daily');
    log.qaBefore = qaBefore.used;
    expect(qaBefore.reserved).toBe(0);
    expect(used(await usageOf(db, userId), 'qa_daily')).toBe(qaBefore.used);
    await page.goto('/knowledge');
    await expectReadingEmpty(page);
    const ask = page.locator('[data-page="P08"]');
    await expect(ask.getByRole('heading', { name: '问老己' })).toBeVisible();
    await ask.getByRole('combobox', { name: '范围' }).selectOption({ label: '全部空间' });
    const pendingAsk = page.waitForResponse((res) =>
      isPost(res, /^\/api\/v1\/conversations\/[^/]+\/messages$/),
    );
    await ask.getByRole('textbox', { name: '继续追问…' }).fill('t8202 空库有没有依据');
    await ask.getByRole('button', { name: '发送' }).click();
    const asked = await pendingAsk;
    log.ask = asked.status();
    expect(asked.status()).toBe(200);
    expect(asked.headers()['content-type'] ?? '').toContain('text/event-stream');
    const bubble = ask.locator('article[data-role="assistant"]');
    await expect(bubble).toHaveCount(1);
    await expect(bubble).toContainText(LABEL);
    await expect(bubble.locator('[data-cell="S13"]')).toBeVisible();
    await expect(bubble.locator('[data-copy-key="qa.no_kb"]')).toHaveText(COPY['qa.no_kb']);
    await expect(bubble.locator('[data-copy-key="qa.non_kb_tag"]')).toHaveText(COPY['qa.non_kb_tag']);
    await expect(bubble.locator('a[data-cite-card]')).toHaveCount(0);
    const qaAfter = await quota(page, 'qa_daily');
    log.qaAfter = qaAfter.used;
    expect(qaAfter.used).toBe(qaBefore.used + 1);
    expect(qaAfter.reserved).toBe(0);
    const qaDb = used(await usageOf(db, userId), 'qa_daily');
    log.qaDb = qaDb;
    expect(qaDb).toBe(qaAfter.used);
    expect(used(await usageOf(db, userId), 'export_daily')).toBe(exportDbBefore);
    const messages = await db.from('message').select('role,status,no_kb_hit,content').eq('user_id', userId);
    if (messages.error) throw new Error(`message ${messages.error.code ?? 'read'}`);
    const assistants = (messages.data ?? []).filter((row) => row.role === 'assistant');
    log.assistantRows = assistants.length;
    expect(assistants).toEqual([{ role: 'assistant', status: 'ok', no_kb_hit: true, content: LABEL }]);
    const still = (await spacesOf(db, userId)).filter((row) => row.deleted_at === null);
    expect(still).toHaveLength(1);

    const fixtureOrigin = process.env.T81_FIXTURE_ORIGIN ?? '';
    expect(new URL(fixtureOrigin).hostname).toBe('127.0.0.1');
    const health = await page.request.get(`${fixtureOrigin}/health`);
    const counts = (await health.json()) as { chat?: number; embed?: number; foreign?: number };
    log.fixture = health.status();
    log.fixtureChat = counts.chat ?? -1;
    log.fixtureEmbed = counts.embed ?? -1;
    log.fixtureForeign = counts.foreign ?? -1;
    expect(health.status()).toBe(200);
    expect(counts.chat).toBeGreaterThanOrEqual(1);
    expect(counts.foreign).toBe(0);
  } finally {
    const counts = await sweep(db, userId);
    Object.assign(log, counts);
    info.annotations.push({ type: 'cleanup', description: JSON.stringify(counts) });
    console.log(`T82-02 ${JSON.stringify(log)}`);
    expect(counts.leftoverUsers).toBe(0);
  }
});
