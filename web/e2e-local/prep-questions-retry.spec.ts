/** T82-01 真邮件码登录。夹具合成结果，只验证接线。不拦截 /api/v1。 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { assertApiUrl, loadIsolatedGate } from './isolated-env';

const LABEL = '合成结果，只验证接线';
const MAIL = loadIsolatedGate().mailUrl;
const CATS = ['behavioral', 'learning', 'pressure', 'project', 'self_awareness', 'technical'];
const JD = path.resolve(__dirname, '../../eval/fixtures/jd/jr-01.md');
const RESUME = path.resolve(__dirname, '../tests/fixtures/resume/resume-redact-sample.md');
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
const session = { token: '' };

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现，再回到拆解页。 */
async function waitForMatchChecklist(page: Page, timeout: number) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
  await page.getByTestId('tab-analysis').click();
  await expect(page).toHaveURL(/\/prep$/);
}

type Db = SupabaseClient;
type Quota = { key: string; used: number; reserved: number; limit: number; remaining: number };
type Question = { id?: string; category?: string };
type Api = { url: () => string; request: () => { method: () => string } };

// prettier-ignore
function must(name: string): string { const value = process.env[name]; if (!value) throw new Error(`missing ${name}`); return value; }
// prettier-ignore
function admin(): Db { const url = assertApiUrl(must('SUPABASE_URL')); return createClient(url, must('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } }); }
// prettier-ignore
function addresses(value: unknown): string[] { if (!Array.isArray(value)) return []; return value.flatMap((item) => { if (!item || typeof item !== 'object') return []; const row = item as Record<string, unknown>; const addr = row.Address ?? row.address; return typeof addr === 'string' ? [addr.toLowerCase()] : []; }); }
// prettier-ignore
async function readCode(id: string, email: string): Promise<string> { const res = await fetch(`${MAIL}/api/v1/message/${encodeURIComponent(id)}`); if (!res.ok) throw new Error(`mailpit message ${res.status}`); const body = (await res.json()) as { Text?: unknown; HTML?: unknown; To?: unknown }; if (!addresses(body.To).includes(email)) throw new Error('mailpit recipient mismatch'); const text = `${typeof body.Text === 'string' ? body.Text : ''}\n${typeof body.HTML === 'string' ? body.HTML : ''}`; const found = [...new Set(text.match(/(?<!\d)\d{6}(?!\d)/g) ?? [])]; if (found.length !== 1 || !found[0]) throw new Error('otp unreadable'); return found[0]; }
// prettier-ignore
async function newestCode(email: string, sinceMs: number, seen: Set<string>): Promise<string> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
    if (!res.ok) throw new Error(`mailpit search ${res.status}`);
    const body = (await res.json()) as { messages?: unknown[] };
    const hits: { id: string; created: number }[] = [];
    for (const item of body.messages ?? []) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const id = typeof row.ID === 'string' ? row.ID : '';
      const created = Date.parse(typeof row.Created === 'string' ? row.Created : '');
      if (id && Number.isFinite(created) && addresses(row.To).includes(email) && created >= sinceMs - 3_000 && !seen.has(id)) hits.push({ id, created });
    }
    const hit = hits.sort((a, b) => b.created - a.created)[0];
    if (hit) { seen.add(hit.id); return readCode(hit.id, email); }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('otp unread');
}
// prettier-ignore
function watch(page: Page, foreign: string[]) { page.on('request', (req) => { const header = req.headers().authorization ?? ''; if (header.toLowerCase().startsWith('bearer ')) session.token = header; const raw = req.url(); if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('about:')) return; let host = 'unparsed'; try { host = new URL(raw).hostname; } catch { host = 'unparsed'; } if (!LOCAL.has(host)) foreign.push(host); }); }
// prettier-ignore
function isApi(response: Api, method: string, pathname: string) { return response.request().method() === method && new URL(response.url()).pathname === pathname; }
// prettier-ignore
async function login(page: Page, email: string, seen: Set<string>) { await page.goto('/login'); await expect(page.getByTestId('email-login')).toBeVisible(); await page.getByTestId('terms').check(); await page.getByTestId('email-login').click(); const dialog = page.getByRole('dialog'); await dialog.getByTestId('email').fill(email); const since = Date.now(); const pending = page.waitForResponse((response) => isApi(response, 'POST', '/api/v1/auth/otp')); await dialog.getByTestId('send-code').click(); const sent = await pending; if (sent.status() !== 204) throw new Error(`otp status ${sent.status()}`); const code = await newestCode(email, since, seen); const verifying = page.waitForResponse((response) => isApi(response, 'POST', '/api/v1/auth/verify')); await dialog.getByTestId('code').fill(code); await dialog.getByTestId('submit').click(); const verified = await verifying; if (!verified.ok()) throw new Error(`verify status ${verified.status()}`); const issued = (await verified.json()) as { session?: { access_token?: string } }; const access = issued.session?.access_token; if (!access) throw new Error('verify missing session'); session.token = `Bearer ${access}`; }
// prettier-ignore
async function postFile(page: Page, nth: number, file: string) { const pending = page.waitForResponse((response) => isApi(response, 'POST', '/api/v1/files')); await page.getByTestId('upload-input').nth(nth).setInputFiles(file); expect((await pending).status()).toBe(201); }
// prettier-ignore
async function quotaOf(page: Page, key: string): Promise<Quota> { if (!session.token) throw new Error('quota missing session'); const res = await page.request.get('/api/v1/quota', { headers: { authorization: session.token } }); if (!res.ok()) throw new Error(`quota ${res.status()}`); const body = (await res.json()) as { items?: Quota[] }; const item = body.items?.find((row) => row.key === key); if (!item) throw new Error(`quota missing ${key}`); expect(item.remaining).toBe(Math.max(0, item.limit - (item.used + item.reserved))); return item; }
// prettier-ignore
async function usageOf(db: Db, userId: string, key: string) { const rows = await db.from('quota_usage').select('used,reserved').eq('user_id', userId).eq('key', key); if (rows.error) throw new Error(`quota_usage ${rows.error.code ?? 'failed'}`); const sum = (field: 'used' | 'reserved') => (rows.data ?? []).reduce((total, row) => total + Number(row[field] ?? 0), 0); return { used: sum('used'), reserved: sum('reserved') }; }
// prettier-ignore
async function agree(page: Page, db: Db, userId: string, key: string, used: number, reserved: number) { const api = await quotaOf(page, key); const stored = await usageOf(db, userId, key); expect([api.used, api.reserved, stored.used, stored.reserved]).toEqual([used, reserved, used, reserved]); await page.goto('/settings'); const row = page.locator(`[data-quota-row="${key}"]`); await expect(row).toBeVisible(); await expect(row).toHaveAttribute('data-used', String(used)); await expect(row).toHaveAttribute('data-reserved', String(reserved)); await expect(row).toHaveAttribute('data-limit', String(api.limit)); await expect(row).toHaveAttribute('data-remaining', String(api.remaining)); }
// prettier-ignore
async function questionIds(page: Page): Promise<string[]> { const raw = await page.locator('[data-testid^="question-"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid') ?? '')); return raw.filter((id) => /^question-[0-9a-f]{8}-[0-9a-f]{4}-/.test(id)).map((id) => id.slice('question-'.length)).sort(); }
// prettier-ignore
async function armStep2() { const res = await fetch(`http://127.0.0.1:${must('PREP_FIXTURE_PORT')}/switch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-prep-fail-step2': '1' }, body: JSON.stringify({ fail_step2_once: true }) }); if (!res.ok) throw new Error(`switch ${res.status}`); }

test.use({ viewport: { width: 1280, height: 2000 }, serviceWorkers: 'block' });

// prettier-ignore
test('AC-09-15 AC-09-4 AC-09-17a AC-09-50 AC-16-10 押题生成与失败步重试', async ({ page, request }) => {
  test.setTimeout(300_000);
  test.info().annotations.push({ type: 'model', description: `${LABEL}；browser-MSW=false` });
  const db = admin();
  const email = `t8302-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}@example.test`;
  const seen = new Set<string>();
  const foreign: string[] = [];
  const steps: Record<string, string> = {};
  let userId = '';
  let cardId = '';
  let flag: unknown;
  let flagOn = false;
  const phase = async (name: string, fn: () => Promise<void>) => { try { await test.step(name, fn); steps[name] = 'pass'; } catch (err) { steps[name] = 'fail'; throw err; } };
  watch(page, foreign);
  try {
    const ping = await fetch(`${MAIL}/api/v1/info`);
    if (!ping.ok) throw new Error(`mailpit info ${ping.status}`);
    const recent = await db.from('otp_send_log').select('id', { count: 'exact', head: true }).eq('email', email).eq('success', true).gte('created_at', new Date(Date.now() - 3_600_000).toISOString());
    if (recent.error) throw new Error(`otp budget ${recent.error.code ?? 'failed'}`);
    if ((recent.count ?? 0) >= 2) throw new Error('otp budget');
    const invited = await db.from('invite_whitelist').insert({ email, note: 'T83-02' });
    if (invited.error) throw new Error(`whitelist ${invited.error.code ?? 'failed'}`);
    const current = await db.from('system_config').select('value').eq('key', 'feature_questions_enabled').maybeSingle();
    if (current.error || current.data == null) throw new Error(`flag ${current.error?.code ?? 'missing'}`);
    flag = current.data.value;
    if (flag !== true) {
      const turned = await db.from('system_config').update({ value: true }).eq('key', 'feature_questions_enabled');
      if (turned.error) throw new Error(`flag write ${turned.error.code ?? 'failed'}`);
      flagOn = true;
    }
    await expect.poll(async () => {
      const res = await request.get('/api/v1/config/public');
      if (!res.ok()) return 'http';
      const body = (await res.json()) as { feature_questions_enabled?: boolean };
      return body.feature_questions_enabled === true ? 'on' : 'off';
    }, { timeout: 75_000, intervals: [500, 1_000, 2_000] }).toBe('on');

    await phase('otp-login', async () => {
      await login(page, email, seen);
      await expect(page).toHaveURL(/\/onboarding$/);
      await page.getByTestId('onboarding-skip').click();
      await expect(page).toHaveURL(/\/knowledge/);
      const profile = await db.from('profile').select('id').eq('email', email).maybeSingle();
      if (profile.error || !profile.data?.id) throw new Error(`profile ${profile.error?.code ?? 'missing'}`);
      userId = String(profile.data.id);
    });

    await phase('create-card', async () => {
      await page.goto('/prep');
      await expect(page.getByTestId('prep-app')).toBeVisible();
      await page.getByTestId('empty-new').click();
      await page.getByRole('textbox', { name: '岗位名' }).fill('T8201离线数仓');
      await postFile(page, 0, JD);
      await expect(page.getByRole('textbox', { name: 'JD' })).not.toHaveValue('');
      await postFile(page, 1, RESUME);
      await expect(page.getByText('已去除个人信息')).toBeVisible();
      const saving = page.waitForResponse((response) => isApi(response, 'POST', '/api/v1/job-cards'));
      await page.getByRole('button', { name: '保存并解析' }).click();
      expect((await saving).status()).toBe(201);
      await expect(page.getByTestId('card-dialog')).toBeHidden();
      await expect(page.getByTestId('generate')).toBeEnabled();
      cardId = String((await page.evaluate(() => sessionStorage.getItem('laoji.prep.card'))) ?? '');
      expect(cardId).not.toBe('');
    });

    const before = await quotaOf(page, 'jobprep_daily');
    expect(before).toMatchObject({ used: 0, reserved: 0 });
    await armStep2();

    await phase('step2-partial', async () => {
      await page.getByTestId('generate').click();
      await expect(page.locator('[data-copy-key="prep.step_failed"]')).toBeVisible({ timeout: 90_000 });
      await expect(page.getByTestId('breakdown')).toContainText(LABEL);
      await expectTwoPrepTabs(page);
      await expect(page.getByTestId('retry-step')).toBeVisible();
      const card = await db.from('job_card').select('analyze_status,step_status').eq('id', cardId).eq('user_id', userId).single();
      if (card.error || !card.data) throw new Error(`job_card ${card.error?.code ?? 'missing'}`);
      const step = card.data.step_status as { breakdown?: string; match?: string; plan?: string };
      expect([card.data.analyze_status, step.breakdown, step.match, step.plan]).toEqual(['partial', 'ok', 'failed', 'skipped']);
      const held = await db.from('quota_reservation').select('status,kind,phase').eq('user_id', userId).eq('job_card_id', cardId);
      if (held.error) throw new Error(`reservation ${held.error.code ?? 'failed'}`);
      expect(held.data).toEqual([expect.objectContaining({ status: 'reserved', kind: 'jobprep_daily', phase: 'awaiting_retry' })]);
      const mid = await quotaOf(page, 'jobprep_daily');
      const midDb = await usageOf(db, userId, 'jobprep_daily');
      expect([mid.used, mid.reserved, midDb.used, midDb.reserved]).toEqual([0, 1, 0, 1]);
    });

    await phase('retry-ready', async () => {
      const pending = page.waitForResponse((response) => isApi(response, 'POST', `/api/v1/job-cards/${cardId}/retry`));
      await page.getByTestId('retry-step').click();
      expect((await pending).status()).toBe(202);
      await waitForMatchChecklist(page, 90_000);
      await expect(page.locator('[data-copy-key="prep.step_failed"]')).toHaveCount(0);
      await expect(page.getByTestId('retry-step')).toHaveCount(0);
      // 押题开关开着：三步完成是 50，押题 ready 才是 100。
      await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '50');
      const card = await db.from('job_card').select('analyze_status').eq('id', cardId).eq('user_id', userId).single();
      if (card.error || !card.data) throw new Error(`job_card ${card.error?.code ?? 'missing'}`);
      expect(card.data.analyze_status).toBe('ready');
      const held = await db.from('quota_reservation').select('status,kind').eq('user_id', userId).eq('kind', 'jobprep_daily');
      if (held.error) throw new Error(`reservation ${held.error.code ?? 'failed'}`);
      expect(held.data?.map((row) => row.status).sort()).toEqual(['settled']);
      await agree(page, db, userId, 'jobprep_daily', before.used + 1, 0);
    });

    await phase('empty-kb-match', async () => {
      const entries = await db.from('entry').select('id', { count: 'exact', head: true }).eq('user_id', userId).is('deleted_at', null);
      if (entries.error) throw new Error(`entry ${entries.error.code ?? 'failed'}`);
      expect(entries.count ?? 0).toBe(0);
      const card = await db.from('job_card').select('match_basis,match_score').eq('id', cardId).eq('user_id', userId).single();
      if (card.error || !card.data) throw new Error(`job_card ${card.error?.code ?? 'missing'}`);
      expect(card.data.match_basis).toBe('resume');
      expect(typeof card.data.match_score).toBe('number');
      await page.goto('/prep/match');
      await expect(page.getByTestId('match-score')).toHaveText(`${card.data.match_score}/100`);
      await expect(page.locator('[data-copy-key="prep.match_guide"]')).toHaveCount(0);
      await expect(page.locator('[data-copy-key="prep.match_no_resume"]')).toHaveCount(0);
      const evidence = page.getByTestId('evidence');
      await expect(evidence.first()).toBeVisible();
      const texts = await evidence.allInnerTexts();
      expect(texts.length).toBeGreaterThan(0);
      expect(texts.every((line) => line.startsWith('简历'))).toBe(true);
      expect(texts.some((line) => line.includes('建设离线数仓'))).toBe(true);
    });

    const questionsBefore = await quotaOf(page, 'questions_daily');
    await phase('questions', async () => {
      await page.goto('/prep/questions');
      await expect(page.getByTestId('questions-panel')).toBeVisible();
      const button = page.getByTestId('questions-generate');
      let status = 0;
      for (let attempt = 0; attempt < 3 && status !== 202; attempt += 1) {
        await expect(button).toBeEnabled();
        const pending = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/questions'));
        await button.click();
        const res = await pending;
        status = res.status();
        if (status === 429) {
          const sec = Number(res.headers()['retry-after']);
          await page.waitForTimeout((Number.isFinite(sec) && sec > 0 ? sec : 60) * 1000 + 500);
        } else if (status !== 202) throw new Error(`questions ${status}`);
      }
      expect(status).toBe(202);
      await expect(page.getByTestId('questions-panel')).toContainText(LABEL);
      let total = 0;
      for (const category of CATS) {
        const count = Number(await page.getByTestId(`question-group-${category}`).getAttribute('data-count'));
        expect(count).toBeGreaterThan(0);
        total += count;
      }
      expect(total).toBeGreaterThanOrEqual(10);
      expect(total).toBeLessThanOrEqual(20);
      const ids = await questionIds(page);
      expect(ids).toHaveLength(total);
      await page.reload();
      await expect(page.getByTestId('questions-panel')).toBeVisible();
      expect(await questionIds(page)).toEqual(ids);
      const saved = await db.from('job_card').select('questions_status,questions_json,progress').eq('id', cardId).eq('user_id', userId).single();
      if (saved.error || !saved.data) throw new Error(`job_card ${saved.error?.code ?? 'missing'}`);
      const list = Array.isArray(saved.data.questions_json) ? (saved.data.questions_json as Question[]) : [];
      expect(saved.data.questions_status).toBe('ready');
      expect(saved.data.progress).toBe(100);
      expect(list.map((item) => item.id).sort()).toEqual(ids);
      expect([...new Set(list.map((item) => item.category))].sort()).toEqual(CATS);
      const job = await quotaOf(page, 'jobprep_daily');
      const jobDb = await usageOf(db, userId, 'jobprep_daily');
      expect([job.used, job.reserved, jobDb.used, jobDb.reserved]).toEqual([before.used + 1, 0, before.used + 1, 0]);
      await agree(page, db, userId, 'questions_daily', questionsBefore.used + 1, 0);
    });
    expect(foreign).toEqual([]);
  } finally {
    if (flagOn) {
      const back = await db.from('system_config').update({ value: flag }).eq('key', 'feature_questions_enabled');
      if (back.error) steps.flag = `restore ${back.error.code ?? 'failed'}`;
    }
    const counts: Record<string, number> = { messages: seen.size };
    if (!userId) {
      const profile = await db.from('profile').select('id').eq('email', email).maybeSingle();
      if (profile.data?.id) userId = String(profile.data.id);
    }
    if (userId) {
      const files = await db.from('upload_file').select('storage_key').eq('user_id', userId);
      const keys = (files.data ?? []).map((row) => row.storage_key).filter((key): key is string => typeof key === 'string' && key.startsWith(`${userId}/`));
      if (keys.length > 0) await db.storage.from('uploads').remove(keys);
      counts.storage = keys.length;
      for (const table of ['llm_call_log', 'event'] as const) {
        const removed = await db.from(table).delete({ count: 'exact' }).eq('user_id', userId);
        counts[table] = removed.count ?? 0;
      }
      const rate = await db.from('rate_limit_counter').delete({ count: 'exact' }).eq('key', `jobprep:user:${userId}`);
      counts.rate_limit_counter = rate.count ?? 0;
      const deleted = await db.auth.admin.deleteUser(userId);
      counts.users = deleted.error ? 0 : 1;
      if (deleted.error) steps.user = deleted.error.code ?? 'failed';
    }
    for (const table of ['invite_whitelist', 'otp_send_log', 'otp_verify_attempt'] as const) {
      const removed = await db.from(table).delete({ count: 'exact' }).eq('email', email);
      counts[table] = removed.count ?? 0;
    }
    if (seen.size) {
      const res = await fetch(`${MAIL}/api/v1/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [...seen] }) });
      counts.messages = res.ok ? seen.size : 0;
    }
    const left: Record<string, number> = {};
    if (userId) {
      for (const table of ['job_card', 'upload_file', 'quota_usage', 'quota_reservation', 'llm_call_log', 'event'] as const) {
        const rows = await db.from(table).select('*', { count: 'exact', head: true }).eq('user_id', userId);
        left[table] = rows.count ?? -1;
      }
    }
    console.log(JSON.stringify({ tag: 'T83-02', steps, counts, left, foreign: foreign.length }));
  }
});
