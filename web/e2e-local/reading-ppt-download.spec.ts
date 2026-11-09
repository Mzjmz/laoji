/**
 * T81-04：读书 → 笔记 → 制作 PPT → 改大纲 → 选模板 → 生成 → 刷新 → 下载 .pptx。
 * signInWithPassword 只准备登录后会话。不启 MSW，不假响应 /api/v1。合成结果，只验证接线。
 */
import { readFileSync } from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { APP_ORIGIN, FIXTURE_ORIGIN } from './ports';

const LABEL = '合成结果，只验证接线';
const BOOK = 'T81-04虚构书';
const NOTE = '接线验证用的合成笔记，不是真实书摘。';
const EDITED = '改过的接线标题';
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
const auth = { persistSession: false, autoRefreshToken: false };

// prettier-ignore
function dbEnv() {
  let parsed: URL;
  try { parsed = new URL(process.env.SUPABASE_URL ?? ''); } catch { throw new Error('SUPABASE_URL missing'); }
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const local = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (!local || parsed.port !== '55321' || !anon || !service) throw new Error('SUPABASE_URL is not local 55321');
  return { url: parsed.origin, anon, service };
}

function adminOf(env: { url: string; service: string }) {
  return createClient(env.url, env.service, { auth });
}

// prettier-ignore
function unzip(buf: Buffer) {
  let eocd = buf.length - 22;
  const min = Math.max(0, buf.length - (22 + 0xffff));
  while (eocd >= min && buf.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < min) throw new Error('no eocd');
  const out = new Map<string, Buffer>();
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0, count = buf.readUInt16LE(eocd + 10); n < count; n += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20), rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32), localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const dataOff = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const compressed = buf.subarray(dataOff, dataOff + compSize);
    const raw = method === 0 ? Buffer.from(compressed) : Buffer.from(inflateRawSync(compressed));
    if (raw.length !== rawSize || (crc32(raw) >>> 0) !== crc) throw new Error(`zip ${name}`);
    out.set(name, raw);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// prettier-ignore
async function pptQuota(db: SupabaseClient, userId: string) {
  const q = await db.from('quota_usage').select('used,reserved').eq('user_id', userId).eq('key', 'ppt_daily');
  if (q.error) throw new Error(`quota ${q.error.code ?? 'failed'}`);
  let used = 0, reserved = 0;
  for (const row of q.data ?? []) {
    used += typeof row.used === 'number' ? row.used : 0;
    reserved += typeof row.reserved === 'number' ? row.reserved : 0;
  }
  return { used, reserved };
}

// prettier-ignore
async function ensureTemplates(db: SupabaseClient) {
  const rows = [['candy_purple', '糖果紫'], ['ink_wash', '水墨雅致'], ['clear_blue', '清爽蓝']] as const;
  let inserted = 0;
  for (const [id, name] of rows) {
    const hit = await db.from('ppt_template').select('id').eq('id', id).maybeSingle();
    if (hit.error) throw new Error(`template read ${hit.error.code ?? 'failed'}`);
    if (hit.data) continue;
    const wrote = await db.from('ppt_template').insert({ id, name, is_active: true });
    if (wrote.error) throw new Error(`template ${id} ${wrote.error.code ?? 'failed'}`);
    inserted += 1;
  }
  return inserted;
}

// prettier-ignore
async function blockRemote(page: Page) {
  const leaked = new Set<string>();
  await page.route('**/*', async (route) => {
    let host = '';
    try { host = new URL(route.request().url()).hostname; } catch { await route.continue(); return; }
    if (!host || LOCAL.has(host)) { await route.continue(); return; }
    leaked.add(new URL(route.request().url()).origin);
    await route.abort('blockedbyclient');
  });
  return leaked;
}

// prettier-ignore
async function adoptSession(page: Page, refreshToken: string) {
  const res = await page.request.post('/api/v1/auth/refresh', { data: { refresh_token: refreshToken } });
  if (!res.ok()) throw new Error(`refresh status ${res.status()}`);
  const cookies = res.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').flatMap((h) => {
    const pair = h.value.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    return eq > 0 ? [{ name: pair.slice(0, eq), value: pair.slice(eq + 1) }] : [];
  });
  if (cookies.length === 0) throw new Error('refresh set no cookie');
  await page.context().addCookies(cookies.map((cookie) => ({
    ...cookie, url: `${APP_ORIGIN}/`, httpOnly: true, secure: true, sameSite: 'Lax' as const,
  })));
}

// prettier-ignore
async function saveDownload(page: Page) {
  const found = new Promise<Download>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timed out')), 60_000);
    const take = (file: Download) => { clearTimeout(timer); resolve(file); };
    page.on('download', take);
    page.on('popup', (popup) => popup.on('download', take));
  });
  await page.getByRole('button', { name: '下载 .pptx' }).click();
  const download = await found;
  const where = new URL(download.url());
  if (!LOCAL.has(where.hostname)) throw new Error(`download host not local: ${where.hostname}`);
  const path = await download.path();
  if (!path) throw new Error('download path missing');
  return { name: download.suggestedFilename(), bytes: readFileSync(path) };
}

// prettier-ignore
test('读书笔记生成 PPT 并下载真实 pptx，下载不重复扣 ppt_daily', async ({ page }) => {
  const env = dbEnv();
  const admin = adminOf(env);
  const leaked = await blockRemote(page);
  const email = `t81-04.${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  let userId = '', storageRemoved = 0, projectRows = 0;
  const templatesInserted = await ensureTemplates(admin);
  const panel = () => page.getByTestId('ppt-panel');
  const click = (root: Locator, name: string) => root.getByRole('button', { name }).click();
  try {
    await test.step('准备本机账号', async () => {
      const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (created.error || !created.data.user) throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
      userId = created.data.user.id;
      const profile = await admin.from('profile').insert({
        id: userId, email, status: 'active', onboarded: true,
        agreed_terms_version: '2026-10-v1', agreed_at: new Date().toISOString(),
      });
      if (profile.error) throw new Error(`profile ${profile.error.code ?? 'failed'}`);
      const anon = createClient(env.url, env.anon, { auth });
      const signed = await anon.auth.signInWithPassword({ email, password });
      const refresh = signed.data.session?.refresh_token;
      if (signed.error || !refresh) throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
      await adoptSession(page, refresh);
    });
    await test.step('建读书会话并写入合成笔记', async () => {
      await page.goto('/reading');
      await expect(page.locator('[data-page="P13"]')).toBeVisible();
      await page.getByRole('button', { name: '新建读书会话', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建读书会话' });
      await dialog.getByLabel('书名').fill(BOOK);
      await dialog.getByLabel('笔记', { exact: true }).fill(NOTE);
      await dialog.getByRole('button', { name: '创建' }).click();
      await expect(page.getByRole('heading', { name: `《${BOOK}》` })).toBeVisible();
      await expect(page.getByText(LABEL)).toBeVisible({ timeout: 60_000 });
    });
    await test.step('确认范围并编辑大纲', async () => {
      expect(await pptQuota(admin, userId)).toEqual({ used: 0, reserved: 0 });
      await page.getByRole('button', { name: '制作 PPT' }).click();
      const root = panel();
      await expect(root).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
      await root.getByLabel('页数').fill('3');
      await click(root, '第1章');
      await click(root, '确认范围');
      await click(root, '下一步：生成大纲');
      await expect(root.getByRole('button', { name: '下一步：选模板' })).toBeVisible({ timeout: 90_000 });
      await root.getByRole('textbox', { name: '第1页标题' }).fill(EDITED);
      await click(root, '下一步：选模板');
    });
    await test.step('选模板并生成', async () => {
      const root = panel();
      const ink = root.getByRole('radio', { name: '水墨雅致' });
      await ink.locator('xpath=..').click();
      await expect(ink).toBeChecked();
      await click(root, '下一步：生成');
      await root.getByRole('button', { name: '生成', exact: true }).click();
      await expect(root.getByRole('button', { name: '下载 .pptx' })).toBeVisible({ timeout: 90_000 });
      await expect(root.getByRole('region', { name: 'PPT 已生成' })).toBeVisible();
    });
    const projectId = (await panel().getAttribute('data-project')) ?? '';
    expect(projectId).toBeTruthy();
    expect(await pptQuota(admin, userId)).toEqual({ used: 1, reserved: 0 });
    await test.step('刷新后同一项目仍可下载', async () => {
      await page.reload();
      await expect(page.getByRole('heading', { name: `《${BOOK}》` })).toBeVisible();
      await page.getByRole('button', { name: '制作 PPT' }).click();
      const root = panel();
      await expect(root).toHaveAttribute('data-project', projectId, { timeout: 30_000 });
      await expect(root.getByRole('button', { name: '下载 .pptx' })).toBeVisible();
      expect(await pptQuota(admin, userId)).toEqual({ used: 1, reserved: 0 });
      const saved = await saveDownload(page);
      expect(saved.name.endsWith('.pptx') && saved.bytes.length > 22).toBe(true);
      expect(saved.bytes.readUInt32LE(0)).toBe(0x04034b50);
      const files = unzip(saved.bytes);
      expect(files.has('[Content_Types].xml') && files.has('ppt/presentation.xml')).toBe(true);
      const slides = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
      expect(slides.length).toBeGreaterThan(0);
      const xml = slides.map((name) => files.get(name)?.toString('utf8') ?? '').join('\n');
      expect(xml.includes(EDITED) && xml.includes(LABEL)).toBe(true);
      expect(await pptQuota(admin, userId)).toEqual({ used: 1, reserved: 0 });
      const row = await admin.from('ppt_project').select('status,file_key,link_reissue_count').eq('id', projectId).eq('user_id', userId).maybeSingle();
      if (row.error || !row.data) throw new Error(`project ${row.error?.code ?? 'missing'}`);
      const fileKey = typeof row.data.file_key === 'string' && row.data.file_key.length > 0;
      expect(row.data.status === 'succeeded' && fileKey && row.data.link_reissue_count === 1).toBe(true);
      projectRows = 1;
      console.log(`pptx_bytes=${saved.bytes.length} slides=${slides.length} file_key=present reissue=1`);
    });
    const statsRes = await fetch(`${FIXTURE_ORIGIN}/stats`);
    const stats = (await statsRes.json()) as { chats?: number; streams?: number; blocked?: number; label?: string };
    expect(statsRes.ok && stats.label === LABEL).toBe(true);
    expect((stats.streams ?? 0) >= 1 && (stats.chats ?? 0) >= 1 && (stats.blocked ?? 0) === 0).toBe(true);
    expect([...leaked]).toEqual([]);
    console.log(`fixture streams=${stats.streams} chats=${stats.chats} templates_inserted=${templatesInserted} leaked=0`);
  } finally {
    if (!userId) return;
    const listed = await admin.storage.from('ppt').list(userId);
    const names = (listed.data ?? []).map((item) => `${userId}/${item.name}`);
    if (names.length) {
      const removed = await admin.storage.from('ppt').remove(names);
      if (!removed.error) storageRemoved = names.length;
    }
    const rows = await admin.from('ppt_project').select('id').eq('user_id', userId);
    projectRows = rows.data?.length ?? projectRows;
    const deleted = await admin.auth.admin.deleteUser(userId);
    const code = deleted.error?.code ?? 'ok';
    console.log(`cleanup user=${deleted.error ? 'failed' : 'deleted'} ppt_project=${projectRows} storage=${storageRemoved} code=${code}`);
    if (deleted.error) throw new Error(`deleteUser ${code}`);
  }
});
