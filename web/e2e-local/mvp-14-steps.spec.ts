import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Download, Page, Response } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { assertApiUrl, loadIsolatedGate } from './isolated-env';
import { expect, test } from './account';

const API_PORT = String(loadIsolatedGate().apiPort);

const LABEL = '合成结果，只验证接线';
// prettier-ignore
const SPACE = 'T8108空间', CAT = 'T8108分类', TITLE = 'T8108标题', EDITED = 'T8108标题改', BODY = 'T8108正文甲乙 T8108KW', ORG = 'T8108整理', CHECK = `${LABEL}：补一条指标口径笔记`;
const JD = path.resolve(__dirname, '../../eval/fixtures/jd/jr-01.md');
const RESUME = path.resolve(__dirname, '../tests/fixtures/resume/resume-redact-sample.md');
// prettier-ignore
const KEYS = ['qa_daily', 'organize_daily', 'jobprep_daily', 'questions_daily', 'ppt_daily', 'export_daily'] as const;
// prettier-ignore
type Gate = { email: string; sendAllowed: () => Promise<void>; releaseSend: () => void; newestCode: (since: number) => Promise<string> };
const pathOf = (res: Response) => new URL(res.url()).pathname;

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现。 */
async function waitForMatchChecklist(page: Page, timeout: number) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
}

// prettier-ignore
const isApi = (res: Response, method: string, pathName: string) => res.request().method() === method && pathOf(res) === pathName;
// prettier-ignore
const waitApi = (page: Page, method: string, pathName: string) => page.waitForResponse((res) => isApi(res, method, pathName));
// prettier-ignore
async function templates() {
  const url = process.env.SUPABASE_URL ?? '', key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  assertApiUrl(url);
  if (!key) throw new Error('local supabase env missing');
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  for (const [id, name] of [['candy_purple', '糖果紫'], ['ink_wash', '水墨雅致'], ['clear_blue', '清爽蓝']] as const) {
    const hit = await db.from('ppt_template').select('id').eq('id', id).maybeSingle();
    if (hit.error || (!hit.data && (await db.from('ppt_template').insert({ id, name, is_active: true })).error)) throw new Error('template failed');
  }
}
// prettier-ignore
async function login(page: Page, account: Gate) {
  await account.sendAllowed(); await page.goto('/login'); await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check(); await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog'), since = Date.now(); await dialog.getByTestId('email').fill(account.email);
  const pending = waitApi(page, 'POST', '/api/v1/auth/otp'); await dialog.getByTestId('send-code').click(); const sent = await pending;
  if (sent.status() !== 204) { account.releaseSend(); throw new Error(`otp status ${sent.status()}`); }
  const verifying = waitApi(page, 'POST', '/api/v1/auth/verify');
  await dialog.getByTestId('code').fill(await account.newestCode(since)); await dialog.getByTestId('submit').click();
  if (!(await verifying).ok()) throw new Error('verify failed');
  return since;
}
// prettier-ignore
async function onboard(page: Page) {
  const role = page.getByRole('checkbox', { name: /数据仓库/ });
  await expect(async () => { if ((await role.getAttribute('aria-checked')) !== 'true') await role.click({ timeout: 3_000 }); await expect(role).toBeChecked({ timeout: 2_000 }); }).toPass({ timeout: 20_000 });
  const pending = waitApi(page, 'POST', '/api/v1/me/onboarding'); await page.getByTestId('onboarding-confirm').click();
  if (!(await pending).ok()) throw new Error('onboarding failed');
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}
// prettier-ignore
async function place(page: Page) {
  const drawer = page.locator('[data-page="P06-drawer"]'); await drawer.getByTestId('drawer-space').selectOption({ label: SPACE });
  const category = drawer.getByTestId('drawer-category');
  await expect(category.locator('option', { hasText: CAT })).toHaveCount(1); await category.selectOption({ label: CAT });
}
// prettier-ignore
function unzip(buf: Buffer) {
  if (buf.length <= 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('zip magic');
  let eocd = buf.length - 22; const min = Math.max(0, buf.length - 22 - 65535);
  while (eocd >= min && buf.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < min) throw new Error('no eocd');
  const out = new Map<string, Buffer>(); let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0, count = buf.readUInt16LE(eocd + 10); n < count; n += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42), name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'), off = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), slice = buf.subarray(off, off + comp);
    out.set(name, Buffer.from(method === 0 ? slice : inflateRawSync(slice))); p += 46 + nameLen + extra + comment;
  }
  return out;
}
// prettier-ignore
function grab(page: Page, click: () => Promise<void>) {
  return new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('download timed out')), 60_000); let settled = false;
    const finish = (err: Error | null, data?: Buffer) => { if (settled) return; settled = true; clearTimeout(timer); page.off('download', onDownload); if (err || !data) reject(err ?? new Error('download empty')); else resolve(data); };
    const local = (address: string) => { const host = new URL(address).hostname; return host === '127.0.0.1' || host === 'localhost'; };
    const onDownload = (download: Download) => { void download.path().then((file) => { if (!file || !local(download.url())) throw new Error('download host'); return readFileSync(file); }).then((data) => finish(null, data)).catch((error: unknown) => finish(error instanceof Error ? error : new Error('download read'))); };
    const onResponse = (response: Response) => { const type = `${response.headers()['content-type'] ?? ''} ${response.headers()['content-disposition'] ?? ''}`; if (!/zip|octet-stream|presentationml|pptx/i.test(type)) return; if (!local(response.url())) { finish(new Error('download host')); return; } void response.body().then((data) => finish(null, data)).catch(() => undefined); };
    page.on('download', onDownload); page.context().on('page', (popup) => { popup.on('download', onDownload); popup.on('response', onResponse); });
    void click().catch((error: unknown) => finish(error instanceof Error ? error : new Error('click')));
  });
}
// prettier-ignore
async function used(page: Page, key: string, authorization: string) {
  if (!authorization.startsWith('Bearer ')) throw new Error('quota auth missing');
  const res = await page.request.get('/api/v1/quota', { headers: { authorization } });
  if (!res.ok()) throw new Error(`quota ${res.status()}`);
  const item = ((await res.json()) as { items?: { key?: string; used?: number; reserved?: number }[] }).items?.find((row) => row.key === key);
  if (!item) throw new Error(`quota missing ${key}`);
  return { used: Number(item.used ?? -1), reserved: Number(item.reserved ?? -1) };
}
// prettier-ignore
test('MVP 步骤 1 到 13', async ({ page, account }) => {
  test.setTimeout(600_000);
  const mark: Record<string, string> = {}; for (let i = 1; i <= 13; i += 1) mark[String(i)] = 'skip';
  const report: Record<string, unknown> = { steps: mark }, started = Date.now(), foreign: string[] = [];
  let sentAt = 0, entryId = '', auth = '';
  page.on('request', (req) => {
    const raw = req.url(); if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('about:')) return;
    try { const url = new URL(raw), host = url.hostname, port = url.port, local = host === '127.0.0.1' || host === 'localhost', header = req.headers().authorization ?? ''; if (header.startsWith('Bearer ') && port === '38108') auth = header; if (!local || (port !== '38108' && port !== API_PORT && port !== '')) foreign.push(port ? `${host}:${port}` : host); }
    catch { foreign.push('unparsed'); }
  });
  const step = async (id: string, fn: () => Promise<void>) => { const t0 = Date.now(); try { await test.step(id, fn); mark[id] = `pass ${Date.now() - t0}`; } catch (error) { mark[id] = `fail ${Date.now() - t0}`; throw error; } };
  try {
    await templates();
    await step('1', async () => { await page.goto('/login'); await expect(page.getByTestId('email-login')).toBeVisible(); });
    await step('2', async () => { sentAt = await login(page, account); await expect(page).toHaveURL(/\/onboarding$/); await expect(page.locator('[data-page="P03"]')).toBeVisible(); });
    await step('3', () => onboard(page));
    await step('4', async () => {
      await page.getByTestId('nav-create-space').click(); await page.getByTestId('space-name').fill(SPACE); await page.getByTestId('create-space-submit').click();
      await expect(page.locator('[data-page="P04"] h1')).toContainText(SPACE);
      await page.getByTestId('new-category').click(); await page.getByTestId('new-category-name').fill(CAT); await page.getByTestId('new-category-submit').click();
      await page.getByTestId('category-item').filter({ hasText: CAT }).click(); await page.getByTestId('first-entry').click(); await place(page);
      await page.getByTestId('drawer-title').fill(TITLE); await page.getByTestId('drawer-text').fill(BODY);
      const pending = waitApi(page, 'POST', '/api/v1/entries'); await page.getByTestId('direct-save').click(); const created = await pending;
      if (created.status() !== 201) throw new Error(`entry status ${created.status()}`);
      entryId = ((await created.json()) as { id?: string }).id ?? ''; if (!entryId) throw new Error('entry id missing');
      await page.reload(); await expect(page.locator('[data-page="P04"]')).toBeVisible(); await page.getByRole('link', { name: TITLE }).click();
      await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${entryId}$`)); await expect(page.getByTestId('detail-title')).toHaveText(TITLE);
      await expect.poll(async () => (await page.getByTestId('detail-content').innerText()).includes(BODY)).toBe(true);
      await page.getByTestId('edit').click(); await expect(page.locator('[data-page="P05-edit"]')).toBeVisible(); await page.getByTestId('title').fill(EDITED);
      const saving = page.waitForResponse((res) => res.request().method() === 'PATCH' && /\/api\/v1\/entries\//.test(pathOf(res))); await page.getByTestId('save').click();
      if (!(await saving).ok()) throw new Error('edit failed');
      await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${entryId}$`)); await page.reload(); await expect(page.getByTestId('detail-title')).toHaveText(EDITED);
    });
    await step('5', async () => {
      await page.goto('/knowledge/search'); await expect(page.locator('[data-page="P07"]')).toBeVisible(); await page.getByTestId('search-mode').selectOption('keyword');
      const pendingSearch = page.waitForResponse((res) => { if (!isApi(res, 'POST', '/api/v1/search')) return false; const data = res.request().postDataJSON() as { mode?: string; query?: string }; return data.mode === 'keyword' && data.query === 'T8108KW'; });
      await page.getByTestId('search-input').fill('T8108KW'); await page.getByTestId('search-submit').click();
      const searched = await pendingSearch, hits = (await searched.json()) as { total?: number; mode_used?: string };
      if (searched.status() !== 200 || hits.mode_used !== 'keyword' || hits.total !== 1) throw new Error(`search ${searched.status()} ${hits.total}`);
      await expect(page.getByTestId('search-hit')).toHaveCount(1); await page.goto('/knowledge');
      const panel = page.locator('[data-page="P08"]');
      await expect(panel.getByRole('heading', { name: '问老己' })).toBeVisible(); await panel.getByRole('combobox', { name: '范围' }).selectOption({ label: '全部空间' });
      const pendingAsk = page.waitForResponse((res) => res.request().method() === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathOf(res)));
      await panel.getByRole('textbox', { name: '继续追问…' }).fill('T8108 这条笔记写了什么'); await panel.getByRole('button', { name: '发送' }).click();
      if ((await pendingAsk).status() !== 200) throw new Error('ask failed'); await expect(panel.locator('article[data-role="assistant"]')).toContainText(LABEL);
      await page.getByTestId('open-drawer').click(); await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible(); await place(page); await page.getByTestId('drawer-text').fill('T8108 待整理笔记');
      const pendingOrg = waitApi(page, 'POST', '/api/v1/organize'); await page.getByTestId('organize').click(); if (!(await pendingOrg).ok()) throw new Error('organize failed');
      await expect(page.locator('[data-page="P06-compare"]')).toContainText(LABEL); await expect(page.getByRole('textbox', { name: '第 1 条标题' })).toHaveValue(ORG);
      const pendingConfirm = page.waitForResponse((res) => res.request().method() === 'POST' && /^\/api\/v1\/organize\/[^/]+\/confirm$/.test(pathOf(res))); await page.getByTestId('confirm-organize').click();
      if ((await pendingConfirm).status() !== 201) throw new Error('confirm failed');
      await page.getByTestId('space-item').filter({ hasText: SPACE }).click(); await expect(page.getByTestId('entry-card').filter({ hasText: ORG })).toBeVisible();
    });
    await step('6', async () => {
      await page.goto('/prep'); await expect(page.getByTestId('prep-app')).toBeVisible(); await page.getByTestId('empty-new').click(); await page.getByRole('textbox', { name: '岗位名' }).fill('T8108离线数仓');
      const upload = async (nth: number, file: string) => { const pending = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().includes('/api/v1/files')); await page.getByTestId('upload-input').nth(nth).setInputFiles(file); return pending; };
      if ((await upload(0, JD)).status() !== 201) throw new Error('jd upload failed'); await expect(page.getByRole('textbox', { name: 'JD' })).not.toHaveValue('');
      if ((await upload(1, RESUME)).status() !== 201) throw new Error('resume upload failed'); await expect(page.getByText('已去除个人信息')).toBeVisible();
    });
    await step('7', async () => {
      const saving = page.waitForResponse((res) => res.request().method() === 'POST' && /\/api\/v1\/job-cards$/.test(pathOf(res)));
      await page.getByRole('button', { name: '保存并解析' }).click(); if ((await saving).status() !== 201) throw new Error('card create failed');
      await expect(page.getByTestId('card-dialog')).toBeHidden(); await expect(page.getByTestId('generate')).toBeEnabled(); await page.getByTestId('generate').click();
      await expect(page.getByTestId('breakdown')).toContainText(LABEL, { timeout: 90_000 }); await expect(page.getByTestId('retry-step')).toBeVisible({ timeout: 90_000 });
      await page.reload(); await expect(page.getByTestId('breakdown')).toContainText(LABEL); await expect(page.getByTestId('retry-step')).toBeVisible();
    });
    await step('8', async () => {
      const before = await used(page, 'jobprep_daily', auth); await page.getByTestId('retry-step').click();
      await waitForMatchChecklist(page, 90_000);
      await expect(page.getByRole('checkbox', { name: CHECK })).toBeVisible();
      const after = await used(page, 'jobprep_daily', auth);
      if (before.used !== 1 || before.reserved !== 0 || after.used !== 1 || after.reserved !== 0) throw new Error(`jobprep ${before.used}/${before.reserved} ${after.used}/${after.reserved}`);
    });
    await step('9', async () => {
      await page.goto('/reading'); await expect(page.locator('[data-page="P13"]')).toBeVisible(); await page.getByRole('button', { name: '新建读书会话', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建读书会话' });
      await dialog.getByLabel('书名').fill('T8108虚构书'); await dialog.getByLabel('笔记', { exact: true }).fill('接线验证用的合成笔记，不是真实书摘。'); await dialog.getByRole('button', { name: '创建' }).click();
      await expect(page.getByRole('heading', { name: '《T8108虚构书》' })).toBeVisible(); await expect(page.getByText(LABEL).first()).toBeVisible({ timeout: 60_000 });
      await page.getByRole('button', { name: '制作 PPT' }).click(); const root = page.getByTestId('ppt-panel');
      await expect(root).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
      await root.getByLabel('页数').fill('3'); await root.getByRole('button', { name: '第1章' }).click(); await root.getByRole('button', { name: '确认范围' }).click(); await root.getByRole('button', { name: '下一步：生成大纲' }).click();
      await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeVisible({ timeout: 90_000 });
      await root.getByRole('textbox', { name: '第1页标题' }).fill('T8108大纲标题'); await root.getByRole('button', { name: '下一步：选模板' }).click();
      const ink = root.getByRole('radio', { name: '水墨雅致' }); await ink.locator('xpath=..').click(); await expect(ink).toBeChecked();
      await root.getByRole('button', { name: '下一步：生成' }).click(); await root.getByRole('button', { name: '生成', exact: true }).click();
      await expect(root.getByRole('button', { name: '下载 .pptx' })).toBeVisible({ timeout: 90_000 });
    });
    await step('10', async () => {
      const files = unzip(await grab(page, () => page.getByRole('button', { name: '下载 .pptx' }).click()));
      const slides = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)), xml = slides.map((name) => files.get(name)?.toString('utf8') ?? '').join('\n');
      if (!files.has('[Content_Types].xml') || slides.length < 1 || !xml.includes('T8108大纲标题') || !xml.includes(LABEL)) throw new Error(`pptx slides=${slides.length}`);
    });
    await step('11', async () => {
      await page.goto('/settings'); const snap: Record<string, string> = {};
      for (const key of KEYS) { const row = page.locator(`[data-quota-row="${key}"]`); await expect(row).toBeVisible(); snap[key] = `${await row.getAttribute('data-used')}/${await row.getAttribute('data-reserved')}`; }
      report.quota = snap; const want: Record<string, string> = { qa_daily: '3/0', organize_daily: '1/0', jobprep_daily: '1/0', questions_daily: '0/0', ppt_daily: '1/0', export_daily: '0/0' };
      for (const key of KEYS) if (snap[key] !== want[key]) throw new Error(`quota ${key}=${snap[key]}`);
    });
    await step('12', async () => {
      await page.getByRole('link', { name: '数据导出' }).click(); await expect(page.getByRole('button', { name: '导出' })).toBeEnabled(); await page.getByRole('button', { name: '导出' }).click();
      await expect(page.getByRole('link', { name: '下载' })).toBeVisible({ timeout: 90_000 });
      const md = [...unzip(await grab(page, () => page.getByRole('link', { name: '下载' }).click())).values()].map((item) => item.toString('utf8')).join('\n');
      if (!md.includes(EDITED) || !md.includes('T8108正文甲乙')) throw new Error('zip missing entry');
    });
    await step('13', async () => {
      await page.goto('/settings'); await page.getByTestId('settings-logout').click(); await page.getByTestId('settings-logout-confirm').click();
      await expect.poll(() => new URL(page.url()).pathname).toBe('/login'); await page.reload(); await expect(page.getByTestId('email-login')).toBeVisible();
      if ((await page.evaluate(async () => (await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })).status)) !== 401) throw new Error('refresh after logout');
      const wait = sentAt + 65_000 - Date.now(); if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      await login(page, account); await expect(page.locator('[data-page="P04"]')).toBeVisible(); await page.goto(`/knowledge/entries/${entryId}`);
      await expect(page.getByTestId('detail-title')).toHaveText(EDITED); await expect.poll(async () => (await page.getByTestId('detail-content').innerText()).includes('T8108正文甲乙')).toBe(true);
    });
    if (foreign.length) throw new Error(`foreign ${foreign.length}`);
  } finally { report.ms = Date.now() - started; report.foreign = foreign.length; console.log(`T81-08 ${JSON.stringify(report)}`); }
});
