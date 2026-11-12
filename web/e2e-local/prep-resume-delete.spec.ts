/** T82-03 简历删除真链。signInWithPassword 只做场景准备。合成结果，只验证接线。 */
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';
import { assertApiUrl } from './isolated-env';

const LABEL = '合成结果，只验证接线';
const CONFIRM = '删除后不可恢复。已建岗位卡里的简历副本不会删除，如需删除请删卡。';
const TITLE = 'T8203简历删除';
const JD = path.resolve(__dirname, '../../eval/fixtures/jd/jr-01.md');
const RESUME = path.resolve(__dirname, '../tests/fixtures/resume/resume-redact-sample.md');
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);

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

const TABLES = ['job_card', 'upload_file', 'llm_call_log', 'quota_reservation'] as const;

type FileRow = {
  id: string;
  filename: string;
  purpose: string;
  storage_key: string;
  resume_text_redacted: string | null;
  file_deleted_at: string | null;
  resume_deleted_at: string | null;
};
type CardRow = {
  resume_file_id: string | null;
  resume_snapshot: string | null;
  analyze_status: string;
};

function must(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function norm(value: unknown): string {
  return String(value ?? '').replaceAll('\r\n', '\n');
}

function objectName(key: string): string {
  const at = key.lastIndexOf('/');
  return at >= 0 ? key.slice(at + 1) : key;
}

function watch(page: Page, foreign: string[]) {
  page.on('request', (req) => {
    let host = 'unparsed';
    try {
      host = new URL(req.url()).hostname;
    } catch {
      host = 'unparsed';
    }
    if (!LOCAL.has(host)) foreign.push(host);
  });
}

async function postFile(page: Page, nth: number, file: string): Promise<void> {
  const pending = page.waitForResponse(
    (res) => res.request().method() === 'POST' && res.url().includes('/api/v1/files'),
  );
  await page.getByTestId('upload-input').nth(nth).setInputFiles(file);
  expect((await pending).status()).toBe(201);
}

async function countOf(admin: SupabaseClient, table: string, userId: string): Promise<number> {
  const row = await admin
    .from(table)
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (row.error) throw new Error(`${table} ${row.error.code ?? 'failed'}`);
  return row.count ?? 0;
}

async function cardOf(admin: SupabaseClient, userId: string, cardId: string): Promise<CardRow> {
  const row = await admin
    .from('job_card')
    .select('resume_file_id,resume_snapshot,analyze_status')
    .eq('user_id', userId)
    .eq('id', cardId)
    .single();
  if (row.error || !row.data) throw new Error(`job_card ${row.error?.code ?? 'missing'}`);
  return row.data as CardRow;
}

async function fileOf(admin: SupabaseClient, userId: string, fileId: string): Promise<FileRow> {
  const row = await admin
    .from('upload_file')
    .select(
      'id,filename,purpose,storage_key,resume_text_redacted,file_deleted_at,resume_deleted_at',
    )
    .eq('user_id', userId)
    .eq('id', fileId)
    .single();
  if (row.error || !row.data) throw new Error(`upload_file ${row.error?.code ?? 'missing'}`);
  return row.data as FileRow;
}

async function folderNames(admin: SupabaseClient, userId: string): Promise<string[]> {
  const listed = await admin.storage.from('uploads').list(userId, { limit: 100 });
  if (listed.error) throw new Error('storage list failed');
  return (listed.data ?? []).filter((file) => file.id).map((file) => file.name);
}

async function prefixedIds(admin: SupabaseClient): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (listed.error) throw new Error('list users failed');
    for (const user of listed.data.users) {
      const email = user.email?.toLowerCase() ?? '';
      if (email.startsWith('tfxfd-') && email.endsWith('@example.test')) ids.push(user.id);
    }
    if (listed.data.users.length < 200) break;
  }
  return ids;
}

async function removeUploads(admin: SupabaseClient, userId: string): Promise<number> {
  const names = await folderNames(admin, userId);
  if (names.length === 0) return 0;
  const removed = await admin.storage
    .from('uploads')
    .remove(names.map((name) => `${userId}/${name}`));
  if (removed.error) throw new Error('storage remove failed');
  return names.length;
}

test('AC-09-47 上传合成简历建卡，确认 prep.resume_delete_confirm 后删除，快照与分析仍在，新建卡不再列出', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const supabaseUrl = must('SUPABASE_URL');
  assertApiUrl(supabaseUrl);
  const admin = createClient(supabaseUrl, must('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = `tfxfd-${crypto.randomUUID()}@example.test`;
  const password = `Local-${crypto.randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user)
    throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
  const userId = created.data.user.id;
  const foreign: string[] = [];
  const steps: Record<string, string> = {};
  let page: Page | undefined;
  let secondStatus: number | null = null;
  let ok = false;
  const phase = async (name: string, fn: () => Promise<void>) => {
    try {
      await test.step(name, fn);
      steps[name] = 'pass';
    } catch (err) {
      steps[name] = 'fail';
      throw err;
    }
  };
  try {
    const profile = await admin.from('profile').insert({
      id: userId,
      email,
      agreed_terms_version: '2026-10-v1',
      agreed_at: new Date().toISOString(),
    });
    if (profile.error) throw new Error(`profile ${profile.error.code ?? 'failed'}`);
    const anon = createClient(supabaseUrl, must('SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signed = await anon.auth.signInWithPassword({ email, password });
    const refresh = signed.data.session?.refresh_token;
    if (signed.error || !refresh) throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
    const planted = await request.post('/api/v1/auth/refresh', {
      data: { refresh_token: refresh },
    });
    if (!planted.ok()) throw new Error(`refresh ${planted.status()}`);
    const token = ((await planted.json()) as { access_token?: string }).access_token;
    if (!token) throw new Error('refresh missing access');
    const onboard = await request.post('/api/v1/me/onboarding', {
      data: { roles: [] },
      headers: { authorization: `Bearer ${token}` },
    });
    if (!onboard.ok()) throw new Error(`onboarding ${onboard.status()}`);
    const context = await browser.newContext({
      storageState: await request.storageState(),
      viewport: { width: 1280, height: 2000 },
      serviceWorkers: 'block',
    });
    page = await context.newPage();
    watch(page, foreign);
    const ui = page;
    let cardId = '';
    let fileId = '';
    let filename = '';
    let resumeKey = '';
    let jdKey = '';
    let snap = '';
    let score = '';
    let fileDeletedAt = '';
    let resumeDeletedAt = '';

    await phase('upload-card', async () => {
      await ui.goto('/prep');
      await expect(ui.getByTestId('prep-app')).toBeVisible();
      await ui.getByTestId('empty-new').click();
      await ui.getByRole('textbox', { name: '岗位名' }).fill(TITLE);
      await postFile(ui, 0, JD);
      await expect(ui.getByRole('textbox', { name: 'JD' })).not.toHaveValue('');
      await postFile(ui, 1, RESUME);
      await expect(ui.getByText('已去除个人信息')).toBeVisible();
      const saving = ui.waitForResponse(
        (res) => res.request().method() === 'POST' && res.url().includes('/api/v1/job-cards'),
      );
      await ui.getByRole('button', { name: '保存并解析' }).click();
      expect((await saving).status()).toBe(201);
      await expect(ui.getByTestId('card-dialog')).toBeHidden();
      await expect(ui.getByTestId('generate')).toBeEnabled();
      await ui.getByTestId('generate').click();
      await expect(ui.getByTestId('breakdown')).toContainText(LABEL, { timeout: 90_000 });
      await waitForMatchChecklist(ui);
      await expect(ui.getByTestId('progress')).toHaveAttribute('data-progress', '100');
      cardId = String((await ui.evaluate(() => sessionStorage.getItem('laoji.prep.card'))) ?? '');
      expect(cardId).not.toBe('');
      const card = await cardOf(admin, userId, cardId);
      expect(card.analyze_status).toBe('ready');
      expect(card.resume_file_id).toBeTruthy();
      snap = norm(card.resume_snapshot);
      expect(snap.length).toBeGreaterThan(0);
      fileId = String(card.resume_file_id);
      const resume = await fileOf(admin, userId, fileId);
      filename = resume.filename;
      resumeKey = resume.storage_key;
      expect(resume.purpose).toBe('resume');
      expect(norm(resume.resume_text_redacted)).toBe(snap);
      expect(resume.resume_deleted_at).toBeNull();
      const files = await admin
        .from('upload_file')
        .select('id,purpose,storage_key')
        .eq('user_id', userId);
      if (files.error || !files.data)
        throw new Error(`upload_file ${files.error?.code ?? 'missing'}`);
      const jd = files.data.find((row) => row.purpose === 'jd');
      if (!jd?.storage_key) throw new Error('jd row missing');
      jdKey = String(jd.storage_key);
      await ui.getByTestId('tab-match').click();
      await expect(ui.getByTestId('match-score')).toBeVisible();
      score = (await ui.getByTestId('match-score').textContent()) ?? '';
      expect(score).toMatch(/^\d+\/100$/);
      await ui.getByTestId('tab-analysis').click();
      await expect(ui.getByTestId('breakdown')).toContainText(LABEL);
    });

    await phase('delete-204', async () => {
      await ui.getByTestId(`menu-${cardId}`).click();
      await ui.getByRole('button', { name: '编辑' }).click();
      const editor = ui.getByRole('dialog', { name: '编辑岗位卡' });
      await expect(editor.getByRole('button', { name: '删除简历' })).toBeVisible();
      await editor.getByRole('button', { name: '删除简历' }).click();
      const confirm = ui.getByRole('dialog', { name: '删除这份简历？' });
      const copy = confirm.locator('[data-copy-key="prep.resume_delete_confirm"]');
      await expect(copy).toHaveAttribute('data-cell', 'J22');
      await expect(copy).toHaveText(CONFIRM);
      const pending = ui.waitForResponse(
        (res) =>
          res.request().method() === 'DELETE' && res.url().includes(`/api/v1/files/${fileId}`),
      );
      await confirm.getByRole('button', { name: '确认删除' }).click();
      const deletedRes = await pending;
      expect(deletedRes.status()).toBe(204);
      await expect(confirm).toBeHidden();
      await expect(editor.getByRole('button', { name: '删除简历' })).toHaveCount(0);
      await editor.getByRole('button', { name: '取消' }).click();
      await expect(editor).toBeHidden();
      const resume = await fileOf(admin, userId, fileId);
      expect(resume.resume_text_redacted).toBeNull();
      expect(resume.file_deleted_at).toBeTruthy();
      expect(resume.resume_deleted_at).toBeTruthy();
      fileDeletedAt = String(resume.file_deleted_at);
      resumeDeletedAt = String(resume.resume_deleted_at);
      const names = await folderNames(admin, userId);
      expect(names).toContain(objectName(jdKey));
      expect(names).not.toContain(objectName(resumeKey));
    });

    await phase('snapshot-ui', async () => {
      const card = await cardOf(admin, userId, cardId);
      expect(card.resume_file_id).toBeNull();
      expect(norm(card.resume_snapshot)).toBe(snap);
      expect(card.analyze_status).toBe('ready');
      await expect(ui.getByText(`面试准备 · ${TITLE}`)).toBeVisible();
      await expect(ui.getByTestId('breakdown')).toContainText(LABEL);
      await expectTwoPrepTabs(ui);
      await expect(ui.getByTestId('progress')).toHaveAttribute('data-progress', '100');
      await ui.getByTestId('tab-match').click();
      await expect(ui.getByRole('heading', { name: /备战清单/ })).toBeVisible();
      await expect(ui.getByTestId('match-score')).toHaveText(score);
    });

    await phase('new-card-dropdown', async () => {
      const listed = ui.waitForResponse(
        (res) =>
          res.request().method() === 'GET' &&
          res.url().includes('/api/v1/files') &&
          res.url().includes('purpose=resume'),
      );
      await ui.getByTestId('new-card').click();
      const filesRes = await listed;
      expect(filesRes.status()).toBe(200);
      const body = (await filesRes.json()) as { items?: { id?: string; filename?: string }[] };
      const items = body.items ?? [];
      expect(items.some((item) => item.id === fileId || item.filename === filename)).toBe(false);
      const createdDialog = ui.getByRole('dialog', { name: '新建岗位卡' });
      const select = createdDialog.getByRole('combobox', { name: '已有简历' });
      await expect(select.locator('option')).toHaveText(['不选简历']);
      const values = await select
        .locator('option')
        .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
      expect(values).not.toContain(fileId);
      await createdDialog.getByRole('button', { name: '取消' }).click();
      await expect(createdDialog).toBeHidden();
    });

    await phase('delete-again', async () => {
      const again = await request.delete(`/api/v1/files/${fileId}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      secondStatus = again.status();
      expect(secondStatus).toBeLessThan(500);
      expect([204, 404]).toContain(secondStatus);
      const resume = await fileOf(admin, userId, fileId);
      expect(resume.resume_text_redacted).toBeNull();
      expect(resume.file_deleted_at).toBe(fileDeletedAt);
      expect(resume.resume_deleted_at).toBe(resumeDeletedAt);
      const card = await cardOf(admin, userId, cardId);
      expect(norm(card.resume_snapshot)).toBe(snap);
      const names = await folderNames(admin, userId);
      expect(names).not.toContain(objectName(resumeKey));
    });

    expect(foreign).toEqual([]);
    ok = true;
  } finally {
    await page
      ?.context()
      .close()
      .catch(() => undefined);
    const ids = new Set(await prefixedIds(admin).catch(() => [] as string[]));
    ids.add(userId);
    let storageRemoved = 0;
    let cleanupError = '';
    for (const id of ids) {
      try {
        storageRemoved += await removeUploads(admin, id);
      } catch {
        cleanupError = 'storage remove failed';
      }
      await admin.from('llm_call_log').delete().eq('user_id', id);
      const deleted = await admin.auth.admin.deleteUser(id);
      if (deleted.error) cleanupError ||= `delete user ${deleted.error.code ?? 'failed'}`;
    }
    const left: Record<string, number> = {};
    for (const table of TABLES) left[table] = await countOf(admin, table, userId).catch(() => -1);
    const leftover = TABLES.filter((table) => (left[table] ?? 0) !== 0);
    console.log(
      JSON.stringify({
        tag: 'T82-03',
        steps,
        cleanup: { users: ids.size, storageRemoved },
        left,
        foreign: foreign.length,
        deleteAgain: secondStatus,
        note: (process.env.PREP_STATUS_NOTE ?? '').replace(/\u001b\[[0-9;]*m/g, '').slice(0, 180),
      }),
    );
    if (ok && (cleanupError || leftover.length > 0)) {
      throw new Error(cleanupError || `leftover ${leftover.join(',')}`);
    }
  }
});
