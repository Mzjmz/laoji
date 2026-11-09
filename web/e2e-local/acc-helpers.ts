/** 串行、PM 排窗、不得在老板试用时跑。不删数据。TRIAL_URL 默认 http://127.0.0.1:3001，无 webServer。OTP 只读 mailpit。ACC_EMAIL_A/B 须为 acc-e2e-<timestamp>-。只读 psql。acc-e2e-jobs.json 与 acc-e2e-state-*.json 运行时才写，不提交。 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test as base, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

const JOBS = path.join(process.cwd(), 'acc-e2e-jobs.json');
const WRITE = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/i;
const MAILBOX = /^acc-e2e-\d+-[a-z0-9._+-]+@[a-z0-9.-]+$/;
const MARK = '__accXss';
const QUOTA = ['qa_daily', 'organize_daily', 'jobprep_daily', 'questions_daily', 'ppt_daily', 'export_daily'] as const;
type Which = 'A' | 'B'; type Job = { id: string; caseId: string; source: string; status: string }; type Jobs = { startedAt: string; updatedAt: string; beforeIds: string[]; jobs: Job[]; lookups: { ai: string[]; llm: string[] } };
const apiIds = new Set<string>(); let seq = 0; const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const statePath = (which: Which) => path.join(process.cwd(), `acc-e2e-state-${which}.json`);
export const tag = () => `${Date.now().toString(36).slice(-4)}${(seq += 1).toString(36)}`;

function watch(page: Page) {
  const bad: string[] = [];
  page.on('console', (msg) => { if (msg.type() === 'error') bad.push(msg.text()); }); page.on('pageerror', (err) => bad.push(String(err)));
  page.on('response', (res) => { if (res.status() >= 500) bad.push(`${res.status()} ${res.url()}`); if ((res.headers()['content-type'] ?? '').includes('json') && res.status() < 400) void res.text().then((body) => { for (const id of body.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []) apiIds.add(id.toLowerCase()); }).catch(() => undefined); });
  return bad;
}
export const test = base.extend({ page: async ({ page }, run, info) => { const bad = watch(page); await run(page); if (fs.existsSync(JOBS)) await settle(info.title.split(' ')[0] ?? 'X'); expect(bad, bad.join('\n')).toEqual([]); } });
export { expect };

const lit = (email: string) => { if (!MAILBOX.test(email) || email.includes('hadeslipipi') || email === 'trial@laoji.local') throw new Error('email refused'); return `'${email}'`; };
export function mailbox(name: 'ACC_EMAIL_A' | 'ACC_EMAIL_B') {
  const value = process.env[name]?.trim().toLowerCase() ?? '';
  test.skip(!MAILBOX.test(value) || value.includes('hadeslipipi') || value === 'trial@laoji.local', `${name} 缺失或不是 acc-e2e-<timestamp>- 已放行邮箱`);
  return value;
}
function psql(query: string) {
  const sql = `set default_transaction_read_only = on;\nbegin;\nset local transaction_read_only = on;\n${query}\nrollback;\n`; if (WRITE.test(sql)) throw new Error('readonly sql rejected');
  const run = spawnSync('docker', ['exec', '-i', 'supabase_db_laoji', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t', '--no-password'], { input: sql, encoding: 'utf8' }); if (run.status !== 0) throw new Error('readonly psql failed'); return (run.stdout ?? '').trim();
}
const readJobs = (): Jobs | null => (fs.existsSync(JOBS) ? JSON.parse(fs.readFileSync(JOBS, 'utf8')) as Jobs : null);
const writeJobs = (file: Jobs) => { file.updatedAt = new Date().toISOString(); fs.writeFileSync(JOBS, `${JSON.stringify(file, null, 2)}\n`); };
function bridgeRows() {
  return psql(`select id::text || '|' || status || '|' || to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from bridge_job`).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => { const [id, status, createdAt] = line.split('|'); return { id: (id ?? '').toLowerCase(), status: status ?? '', createdAt: createdAt ?? '' }; });
}
export function seed() {
  if (readJobs()) return;
  writeJobs({ startedAt: new Date().toISOString(), updatedAt: '', beforeIds: psql('select id::text from bridge_job').split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean), jobs: [], lookups: { ai: [], llm: [] } });
}
async function settle(caseId: string) {
  const file = readJobs(); if (!file) return; const fresh = () => bridgeRows().filter((row) => !file.beforeIds.includes(row.id)); let rows = fresh();
  while (rows.some((row) => row.status === 'queued' || row.status === 'running')) { if (rows.some((row) => (row.status === 'queued' || row.status === 'running') && Date.now() - Date.parse(row.createdAt) > 120_000)) throw new Error('X-04 queued longer than 2 min'); await sleep(2_000); rows = fresh(); }
  const known = new Set(file.jobs.map((job) => job.id)); const added = rows.filter((row) => !known.has(row.id)).map((row) => ({ id: row.id, caseId, source: apiIds.has(row.id) ? 'api' : 'bridge_diff', status: row.status })); file.jobs.push(...added);
  if (caseId === 'Q-01' && added.some((job) => job.status !== 'succeeded')) throw new Error('Q-01 bridge_job not succeeded');
  const emails = ['ACC_EMAIL_A', 'ACC_EMAIL_B'].map((name) => process.env[name]?.trim().toLowerCase() ?? '').filter((value) => MAILBOX.test(value));
  if (emails.length) for (const line of psql(`select 'ai|' || id::text from ai_task where user_id in (select id from auth.users where email in (${emails.map(lit).join(',')})) union all select 'llm|' || id::text from llm_call_log where user_id in (select id from auth.users where email in (${emails.map(lit).join(',')}))`).split(/\r?\n/)) { const [kind, id] = line.trim().split('|'); if (kind === 'ai' && id && !file.lookups.ai.includes(id)) file.lookups.ai.push(id); if (kind === 'llm' && id && !file.lookups.llm.includes(id)) file.lookups.llm.push(id); }
  writeJobs(file);
}
async function restore(context: BrowserContext, which: Which) {
  if (!fs.existsSync(statePath(which))) return false;
  const state = JSON.parse(fs.readFileSync(statePath(which), 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0]; origins?: { origin: string; localStorage: { name: string; value: string }[] }[] };
  if (state.cookies?.length) await context.addCookies(state.cookies); await context.addInitScript((origins) => { const hit = origins.find((item) => item.origin === location.origin); for (const pair of hit?.localStorage ?? []) localStorage.setItem(pair.name, pair.value); }, state.origins ?? []); return true;
}
const save = (context: BrowserContext, which: Which) => context.storageState({ path: statePath(which) });
export const forget = (which: Which) => fs.rmSync(statePath(which), { force: true });
async function otp(email: string, since: number) {
  const base = process.env.MAILPIT_URL?.trim() || 'http://127.0.0.1:55324';
  for (let left = Date.now() + 90_000; Date.now() < left;) {
    const body = await (await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json() as { messages?: { ID: string; Created: string }[] };
    const hit = [...(body.messages ?? [])].sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created)).find((item) => Date.parse(item.Created) >= since - 5_000); const text = hit ? await (await fetch(`${base}/api/v1/message/${hit.ID}`)).text() : ''; const code = text.toLowerCase().includes(email) ? text.match(/\b(\d{6})\b/) : null; if (code?.[1]) return code[1]; await sleep(1_000);
  }
  throw new Error('mailpit code missing');
}
async function signIn(page: Page, email: string) {
  await page.goto('/login'); await page.getByTestId('terms').check(); await page.getByTestId('email-login').click(); const dialog = page.getByRole('dialog'); await dialog.getByTestId('email').fill(email); let since = 0;
  for (let i = 0; i < 4; i += 1) { since = Date.now(); const pending = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().includes('/auth/otp'), { timeout: 30_000 }); await dialog.getByTestId('send-code').click(); if ((await pending).status() !== 429) break; if (i === 3) throw new Error('otp cooldown'); await page.waitForTimeout(20_000); }
  await dialog.getByTestId('code').fill(await otp(email, since)); await dialog.getByTestId('submit').click(); await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
}
export async function loginOnly(page: Page, context: BrowserContext, which: Which) {
  seed(); const email = mailbox(which === 'A' ? 'ACC_EMAIL_A' : 'ACC_EMAIL_B'); await restore(context, which); await page.goto('/knowledge');
  if (page.url().includes('/login')) await signIn(page, email); await save(context, which);
}
export async function enter(page: Page, context: BrowserContext) {
  await loginOnly(page, context, 'A'); if (!page.url().includes('/onboarding')) return;
  await page.getByRole('checkbox', { name: /数据仓库/ }).click(); await page.getByTestId('onboarding-confirm').click(); await expect(page.locator('[data-page="P04"]')).toBeVisible(); await save(context, 'A');
}
export async function confirmRole(page: Page, context: BrowserContext) {
  seed(); await restore(context, 'A'); await page.goto('/knowledge'); if (!page.url().includes('/onboarding')) test.skip(true, '账号 A 已完成引导');
  await page.getByRole('checkbox', { name: /数据仓库/ }).click(); await page.getByTestId('onboarding-confirm').click(); await expect(page.locator('[data-page="P04"]')).toBeVisible(); await page.reload();
  await expect(page).not.toHaveURL(/onboarding/); await expect(page.locator('[data-page="P04"]')).toBeVisible(); await save(context, 'A');
}
export async function openDrawer(page: Page) {
  await expect(page.getByTestId('first-entry').or(page.getByTestId('open-drawer')).first()).toBeVisible();
  if (await page.getByTestId('first-entry').isVisible()) await page.getByTestId('first-entry').click(); else await page.getByTestId('open-drawer').click(); await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
}
async function pickSpace(page: Page) {
  const space = page.getByTestId('drawer-space'); if (await space.inputValue()) return; const value = await space.locator('option').first().getAttribute('value'); if (value) await space.selectOption(value);
}
export async function makeEntry(page: Page, title: string, body: string) {
  await openDrawer(page); await page.getByTestId('tab-text').click(); await pickSpace(page); await page.getByTestId('drawer-title').fill(title); await page.getByTestId('drawer-text').fill(body);
  const pending = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().includes('/api/v1/entries'));
  await page.getByTestId('direct-save').click(); expect((await pending).status()).toBe(201); await page.getByRole('link', { name: title, exact: true }).click(); await expect(page.getByTestId('detail-title')).toContainText(title);
}
export async function makeSpace(page: Page) {
  const name = `s${tag()}`.slice(0, 20); await page.getByTestId('nav-create-space').click(); await page.getByTestId('space-name').fill(name); await page.getByTestId('create-space-submit').click();
  await expect(page.locator('[data-page="P04"] h1')).toContainText(name); await page.reload(); await expect(page.locator('[data-page="P04"] h1')).toContainText(name);
}
export async function makeCategory(page: Page) {
  const name = `c${tag()}`.slice(0, 20); await page.getByTestId('new-category').click(); await page.getByTestId('new-category-name').fill(name); await page.getByTestId('new-category-submit').click();
  const item = page.getByTestId('category-item').filter({ hasText: name }); await expect(item).toBeVisible(); await page.reload(); await expect(item).toBeVisible();
}
export async function editTitle(page: Page) {
  const title = `e${tag()}`; const next = `${title}x`; await makeEntry(page, title, '正文'); await page.getByTestId('edit').click(); await page.getByTestId('title').fill(next); await page.getByTestId('save').click();
  await expect(page.getByTestId('detail-title')).toContainText(next); await page.reload(); await expect(page.getByTestId('detail-title')).toContainText(next);
}
export async function removeEntry(page: Page) {
  const title = `d${tag()}`; await makeEntry(page, title, '待删'); await page.getByTestId('delete-entry').click(); await page.getByTestId('delete-entry-confirm').click();
  await expect(page).toHaveURL(/\/knowledge/); await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(0); await page.reload(); await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(0);
}
export async function uploadOnly(page: Page) {
  await openDrawer(page); const tab = page.getByTestId('tab-file'); if ((await tab.count()) === 0) test.skip(true, '上传文件入口不存在'); await tab.click();
  await page.getByTestId('upload-input').setInputFiles({ name: 'acc-note.md', mimeType: 'text/markdown', buffer: Buffer.from('# acc\n') });
  await expect(page.getByTestId('uploaded')).toContainText('已上传：acc-note.md'); await expect(page.getByTestId('direct-save')).toBeDisabled(); await page.reload(); await openDrawer(page); await expect(page.getByTestId('tab-file')).toBeVisible(); await expect(page.getByRole('link', { name: 'acc-note.md', exact: true })).toHaveCount(0);
}
async function assertClean(page: Page) {
  await expect(page.getByTestId('detail-content')).toContainText('<script>'); await expect(page.getByTestId('detail-content')).toContainText('onerror'); await expect(page.getByTestId('detail-content')).toContainText('javascript:');
  const dom = await page.locator('[data-page="P05-detail"]').evaluate((root) => ({ scripts: root.querySelectorAll('script').length, onerror: root.querySelectorAll('[onerror]').length, svgOnload: root.querySelectorAll('svg[onload]').length, handlers: root.querySelectorAll('[onload], [onclick]').length, iframes: root.querySelectorAll('iframe').length, jsHrefs: root.querySelectorAll('a[href^="javascript:" i]').length, badHrefs: [...root.querySelectorAll('[data-testid="detail-content"] a[href]')].filter((node) => !/^(https?:|mailto:)/i.test(node.getAttribute('href') ?? '')).length }));
  expect(dom).toEqual({ scripts: 0, onerror: 0, svgOnload: 0, handlers: 0, iframes: 0, jsHrefs: 0, badHrefs: 0 });
  expect(await page.evaluate((name) => (window as unknown as Record<string, unknown>)[name] != null, MARK)).toBe(false);
}
export async function xssEntry(page: Page) {
  const dialogs: string[] = []; page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  const body = [`说明 <script>window.${MARK}=1;alert(1)</script> 结束`, `<img src="x" onerror="window.${MARK}=1;alert(1)">`, `<svg onload="window.${MARK}=1"></svg>`, `<iframe src="javascript:window.${MARK}=1"></iframe>`, `<iframe srcdoc="<script>parent.${MARK}=1</script>"></iframe>`, `<div onclick="window.${MARK}=1">raw</div> <a href="javascript:window.${MARK}=1">raw</a>`, `[x](javascript:window.${MARK}=1) [y](jav&#x61;script:window.${MARK}=1)`].join('\n\n');
  await makeEntry(page, `x${tag()}`, body); await assertClean(page); await page.reload(); await assertClean(page); expect(dialogs).toEqual([]);
}
export async function hiddenFromB(page: Page, browser: Browser) {
  const title = `h${tag()}`; const other = await browser.newContext(); const pageB = await other.newPage(); const bad = watch(pageB);
  await makeEntry(page, title, '仅 A'); await loginOnly(pageB, other, 'B');
  if (pageB.url().includes('/onboarding')) { await pageB.getByTestId('onboarding-skip').click(); await expect(pageB.locator('[data-page="P04"]')).toBeVisible(); }
  await expect(pageB.getByRole('link', { name: title, exact: true })).toHaveCount(0); await pageB.reload(); await expect(pageB.getByRole('link', { name: title, exact: true })).toHaveCount(0); await other.close(); await page.reload(); await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible(); expect(bad, bad.join('\n')).toEqual([]);
}
export async function ask(page: Page) {
  const question = `accq${tag()}`; const panel = page.locator('[data-page="P08"]'); await expect(panel).toBeVisible(); await panel.getByRole('combobox', { name: '范围' }).selectOption('all'); await panel.getByRole('textbox', { name: '继续追问…' }).fill(question);
  const pending = page.waitForResponse((res) => res.request().method() === 'POST' && /\/api\/v1\/conversations\/[^/]+\/messages/.test(new URL(res.url()).pathname), { timeout: 180_000 });
  await panel.getByRole('button', { name: '发送', exact: true }).click(); await pending; await expect(panel.locator('article[data-role="assistant"]').or(panel.getByRole('alert')).first()).toBeVisible({ timeout: 180_000 });
  await page.reload(); await expect(page.locator('[data-page="P08"]')).toContainText(question);
}
export async function quotas(page: Page) {
  await page.goto('/settings'); const region = page.getByRole('region', { name: '今日剩余额度' }); const remaining: string[] = [];
  for (const key of QUOTA) { const row = region.locator(`[data-quota-row="${key}"]`); await expect(row).toHaveAttribute('data-used', /.*/); await expect(row).toHaveAttribute('data-reserved', /.*/); await expect(row).toHaveAttribute('data-limit', /.*/); remaining.push((await row.getAttribute('data-remaining')) ?? ''); }
  await expect(page.getByTestId('quota-reset')).toHaveText('每天 0 点（北京时间）重置'); await page.reload();
  for (let i = 0; i < QUOTA.length; i += 1) await expect(region.locator(`[data-quota-row="${QUOTA[i]}"]`)).toHaveAttribute('data-remaining', remaining[i] ?? '');
}
export async function qaQuota(page: Page) {
  await page.goto('/settings'); const raw = psql(`select coalesce((select used::text || '|' || reserved::text from quota_usage where user_id = (select id from auth.users where email = ${lit(mailbox('ACC_EMAIL_A'))}) and key = 'qa_daily' and date = (timezone('Asia/Shanghai', now()))::date), '0|0')`) || '0|0';
  const [used, reserved] = raw.split('|'); const row = page.locator('[data-quota-row="qa_daily"]');
  await expect(row).toHaveAttribute('data-used', used ?? '0'); await expect(row).toHaveAttribute('data-reserved', reserved ?? '0'); await page.reload(); await expect(row).toHaveAttribute('data-used', used ?? '0'); await expect(row).toHaveAttribute('data-reserved', reserved ?? '0');
}
export async function nickname(page: Page) {
  await page.goto('/settings'); const name = `n${tag()}`.slice(0, 20); await page.getByRole('textbox', { name: '昵称' }).fill(name);
  const pending = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().includes('/api/v1/me') && res.ok()); await page.getByTestId('save-nickname').click(); await pending; await page.reload(); await expect(page.getByRole('textbox', { name: '昵称' })).toHaveValue(name);
}
export async function avatar(page: Page) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.goto('/settings'); await page.getByRole('region', { name: '头像' }).locator('input[type="file"]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByTestId('settings-avatar')).toBeVisible(); await page.reload(); await expect(page.getByTestId('settings-avatar')).toBeVisible();
}
export async function legal(page: Page) {
  await page.goto('/settings/legal'); await expect(page.getByRole('heading', { name: '协议与隐私' })).toBeVisible(); await expect(page.getByRole('link', { name: '用户协议' })).toBeVisible();
  await page.reload(); await expect(page.getByRole('heading', { name: '协议与隐私' })).toBeVisible(); await expect(page.getByRole('link', { name: '用户协议' })).toBeVisible();
}
export async function logoutAndBack(page: Page, context: BrowserContext) {
  await page.goto('/settings'); await page.getByTestId('settings-logout').click(); await page.getByTestId('settings-logout-confirm').click();
  await page.waitForURL(/\/login/); await page.reload(); await expect(page).toHaveURL(/\/login/); await page.goto('/knowledge'); await expect(page).toHaveURL(/\/login/);
  forget('A'); await signIn(page, mailbox('ACC_EMAIL_A')); await save(context, 'A'); await page.reload(); await expect(page).not.toHaveURL(/\/login/);
}
