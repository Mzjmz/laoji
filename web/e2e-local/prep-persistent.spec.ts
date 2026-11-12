/** T81-03 登录后真链。signInWithPassword 只做场景准备。fixture 合成结果，未评定真实模型质量。合成结果，只验证接线。 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';
import { assertApiUrl } from './isolated-env';

const LABEL = '合成结果，只验证接线';
const CHECK = `${LABEL}：补一条指标口径笔记`;
const APP = 'http://127.0.0.1:34103';
const JD = path.resolve(__dirname, '../../eval/fixtures/jd/jr-01.md');
const RESUME = path.resolve(__dirname, '../tests/fixtures/resume/resume-redact-sample.md');
const EXPECTED = path.resolve(__dirname, '../tests/fixtures/resume/resume-redact-expected.md');
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
const TABLES = ['job_card', 'upload_file', 'llm_call_log', 'quota_reservation'] as const;
type Quota = { key: string; used: number; reserved: number; limit: number; remaining: number };

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现，再回到拆解页。 */
async function waitForMatchChecklist(page: Page) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible();
  await page.getByTestId('tab-analysis').click();
  await expect(page).toHaveURL(/\/prep$/);
}

// prettier-ignore
function must(name: string): string { const v = process.env[name]; if (!v) throw new Error(`missing ${name}`); return v; }
// prettier-ignore
function norm(v: unknown): string { return String(v ?? '').replaceAll('\r\n', '\n'); }
// prettier-ignore
async function readJson(res: Response, what: string): Promise<unknown> { if (!res.ok) throw new Error(`${what} ${res.status}`); return res.json(); }
// prettier-ignore
async function quotaOf(token: string): Promise<Quota> { const body = (await readJson(await fetch(`${APP}/api/v1/quota`, { headers: { authorization: `Bearer ${token}` } }), 'quota')) as { items?: Quota[] }; const item = body.items?.find((x) => x.key === 'jobprep_daily'); if (!item) throw new Error('quota missing jobprep_daily'); expect(item.remaining).toBe(Math.max(0, item.limit - (item.used + item.reserved))); return item; }
// prettier-ignore
async function countOf(admin: SupabaseClient, table: string, userId: string): Promise<number> { const r = await admin.from(table).select('*', { count: 'exact', head: true }).eq('user_id', userId); if (r.error) throw new Error(`${table} ${r.error.code ?? 'failed'}`); return r.count ?? 0; }
// prettier-ignore
function watch(page: Page, foreign: string[]) {
  page.on('request', (req) => {
    let host = 'unparsed';
    try { host = new URL(req.url()).hostname; } catch { host = 'unparsed'; }
    if (!LOCAL.has(host)) foreign.push(host);
  });
}
// prettier-ignore
async function postFile(page: Page, nth: number, file: string): Promise<void> {
  const pending = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/files'));
  await page.getByTestId('upload-input').nth(nth).setInputFiles(file);
  expect((await pending).status()).toBe(201);
}
// prettier-ignore
test('AC-09-2 AC-09-8 AC-09-26 AC-16-10 上传简历和 JD，三步成功，刷新仍是同一张卡，额度不重复扣', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const supabaseUrl = must('SUPABASE_URL');
  assertApiUrl(supabaseUrl);
  const admin = createClient(supabaseUrl, must('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `t81-03.${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
  const userId = created.data.user.id;
  const foreign: string[] = [];
  const steps: Record<string, string> = {};
  let page: Page | undefined;
  const phase = async (name: string, fn: () => Promise<void>) => {
    try { await test.step(name, fn); steps[name] = 'pass'; } catch (err) { steps[name] = 'fail'; throw err; }
  };
  try {
    const profile = await admin.from('profile').insert({ id: userId, email, agreed_terms_version: '2026-10-v1', agreed_at: new Date().toISOString() });
    if (profile.error) throw new Error(`profile ${profile.error.code ?? 'failed'}`);
    const anon = createClient(supabaseUrl, must('SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await anon.auth.signInWithPassword({ email, password });
    const refresh = signed.data.session?.refresh_token;
    if (signed.error || !refresh) throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
    if (refresh.length > 4096) throw new Error('refresh token too long');
    const planted = await request.post('/api/v1/auth/refresh', { data: { refresh_token: refresh } });
    if (!planted.ok()) throw new Error(`refresh ${planted.status()}`);
    const token = ((await planted.json()) as { access_token?: string }).access_token;
    if (!token) throw new Error('refresh missing access');
    const onboard = await request.post('/api/v1/me/onboarding', { data: { roles: [] }, headers: { authorization: `Bearer ${token}` } });
    if (!onboard.ok()) throw new Error(`onboarding ${onboard.status()}`);
    const context = await browser.newContext({ storageState: await request.storageState(), viewport: { width: 1280, height: 2000 }, serviceWorkers: 'block' });
    page = await context.newPage();
    watch(page, foreign);
    const ui = page;
    const before = await quotaOf(token);
    expect(before).toMatchObject({ used: 0, reserved: 0 });
    expect(before.limit).toBeGreaterThan(0);
    await phase('upload', async () => {
      await ui.goto('/prep');
      await expect(ui.getByTestId('prep-app')).toBeVisible();
      await ui.getByTestId('empty-new').click();
      await ui.getByRole('textbox', { name: '岗位名' }).fill('T8103离线数仓');
      await postFile(ui, 0, JD);
      await expect(ui.getByRole('textbox', { name: 'JD' })).not.toHaveValue('');
      await postFile(ui, 1, RESUME);
      await expect(ui.getByText('已去除个人信息')).toBeVisible();
      const saving = ui.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/job-cards'));
      await ui.getByRole('button', { name: '保存并解析' }).click();
      expect((await saving).status()).toBe(201);
      await expect(ui.getByTestId('card-dialog')).toBeHidden();
      await expect(ui.getByTestId('generate')).toBeEnabled();
    });
    await phase('generate', async () => {
      await ui.getByTestId('generate').click();
      await expect(ui.getByTestId('breakdown')).toContainText(LABEL, { timeout: 90_000 });
      await waitForMatchChecklist(ui);
      await expect(ui.getByTestId('progress')).toHaveAttribute('data-progress', '100');
    });
    const cardId = String(await ui.evaluate(() => sessionStorage.getItem('laoji.prep.card')) ?? '');
    expect(cardId).not.toBe('');
    const after = await quotaOf(token);
    expect(after).toMatchObject({ used: 1, reserved: 0, limit: before.limit, remaining: before.limit - 1 });
    await phase('reload', async () => {
      await ui.reload();
      await expect(ui.getByTestId('breakdown')).toContainText(LABEL);
      await expectTwoPrepTabs(ui);
      await expect(ui.getByTestId('progress')).toHaveAttribute('data-progress', '100');
      expect(await ui.evaluate(() => sessionStorage.getItem('laoji.prep.card'))).toBe(cardId);
    });
    expect(await quotaOf(token)).toMatchObject({ used: 1, reserved: 0 });
    await phase('checklist', async () => {
      await ui.getByTestId('tab-match').click();
      const box = ui.getByRole('checkbox', { name: CHECK });
      await expect(box).toBeVisible();
      await box.click();
      await expect(box).toBeChecked();
      await ui.reload();
      await ui.getByTestId('tab-match').click();
      await expect(ui.getByRole('checkbox', { name: CHECK })).toBeChecked();
    });
    const checked = await quotaOf(token);
    expect(checked).toMatchObject({ used: 1, reserved: 0, remaining: before.limit - 1 });
    await phase('same-card', async () => {
      const got = (await readJson(await fetch(`${APP}/api/v1/job-cards/${cardId}`, { headers: { authorization: `Bearer ${token}` } }), 'card')) as {
        id?: string; analyze_status?: string; progress?: number; redact_status?: string;
        step_status?: { breakdown?: string; match?: string; plan?: string };
        breakdown?: { summary?: string } | null; match?: { score?: number | null } | null;
        plan?: { checklist?: { text?: string; done?: boolean }[] } | null;
      };
      expect([got.id, got.analyze_status, got.progress, got.redact_status, got.step_status?.breakdown, got.step_status?.match, got.step_status?.plan, !!got.breakdown?.summary?.includes(LABEL), got.plan?.checklist?.[0]?.text, got.plan?.checklist?.[0]?.done]).toEqual([cardId, 'ready', 100, 'ok', 'ok', 'ok', 'ok', true, CHECK, true]);
      await expect(ui.getByText('面试准备 · T8103离线数仓')).toBeVisible();
      await expect(ui.getByTestId('match-score')).toHaveText(`${got.match?.score}/100`);
      await expect(ui.getByTestId('quota-left')).toHaveText(`岗位解析今日剩 ${checked.remaining}/${checked.limit}`);
    });
    await phase('db-fixture', async () => {
      const card = await admin.from('job_card').select('resume_snapshot,resume_file_id,jd_file_id,redact_status').eq('id', cardId).eq('user_id', userId).single();
      if (card.error || !card.data) throw new Error(`job_card ${card.error?.code ?? 'missing'}`);
      const snap = norm(card.data.resume_snapshot);
      expect(snap).toBe(norm(fs.readFileSync(EXPECTED, 'utf8')));
      expect(card.data.redact_status).toBe('ok');
      const files = await admin.from('upload_file').select('id,purpose,redact_status,extracted_text,file_deleted_at,resume_text_redacted,redacted_count,storage_key').eq('user_id', userId);
      if (files.error || !files.data) throw new Error(`upload_file ${files.error?.code ?? 'missing'}`);
      const resume = files.data.find((row) => row.id === card.data.resume_file_id);
      const jd = files.data.find((row) => row.id === card.data.jd_file_id);
      if (!resume || !jd) throw new Error('upload rows missing');
      expect([resume.purpose, resume.redact_status, resume.extracted_text, typeof resume.file_deleted_at, (resume.redacted_count ?? 0) > 0, norm(resume.resume_text_redacted) === snap, jd.purpose, jd.file_deleted_at]).toEqual(['resume', 'ok', null, 'string', true, true, 'jd', null]);
      expect((await admin.storage.from('uploads').download(String(resume.storage_key))).data).toBeNull();
      expect((await admin.storage.from('uploads').download(String(jd.storage_key))).data).not.toBeNull();
      const calls = await admin.from('llm_call_log').select('scene,ok,cost_usd').eq('user_id', userId).order('id', { ascending: true });
      if (calls.error || !calls.data) throw new Error(`llm_call_log ${calls.error?.code ?? 'missing'}`);
      expect(calls.data.map((row) => row.scene)).toEqual(['job_analyze', 'job_match', 'job_plan']);
      expect(calls.data.every((row) => row.ok === true && Number(row.cost_usd) === 0)).toBe(true);
      const health = (await readJson(await fetch(`http://127.0.0.1:${must('PREP_FIXTURE_PORT')}/health`), 'fixture')) as { label?: string; scenes?: string[]; remote?: number };
      expect(health).toMatchObject({ label: LABEL, scenes: ['job_analyze', 'job_match', 'job_plan'], remote: 0 });
    });
    expect(foreign).toEqual([]);
  } finally {
    await page?.context().close().catch(() => undefined);
    const keys = await admin.from('upload_file').select('storage_key').eq('user_id', userId);
    const mine = (keys.data ?? []).map((row) => row.storage_key).filter((key): key is string => typeof key === 'string' && key.startsWith(`${userId}/`));
    if (mine.length > 0) await admin.storage.from('uploads').remove(mine);
    const owned: Record<string, number> = {};
    for (const table of TABLES) owned[table] = await countOf(admin, table, userId).catch(() => -1);
    if ((owned.llm_call_log ?? 0) > 0) await admin.from('llm_call_log').delete().eq('user_id', userId);
    const deleted = await admin.auth.admin.deleteUser(userId);
    const left: Record<string, number> = {};
    for (const table of TABLES) left[table] = await countOf(admin, table, userId).catch(() => -1);
    console.log(JSON.stringify({ tag: 'T81-03', steps, owned, left, storageRemoved: mine.length, foreign: foreign.length, note: (process.env.PREP_STATUS_NOTE ?? '').replace(/\u001b\[[0-9;]*m/g, ''), deleted: deleted.error ? (deleted.error.code ?? 'failed') : 'ok' }));
  }
});
