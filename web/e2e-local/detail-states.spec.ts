/** T84-03：删掉的岗位卡、读书会话、对话刷新后是 S39，不再停在加载。真库，不拦截 /api/v1。 */
import { expect, test, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { COPY } from '@/lib/generated/error-map';
import { loadIsolatedGate } from './isolated-env';

const gate = loadIsolatedGate();
const ORIGIN = gate.apiUrl;
const PREFIX = 't8403-';
const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。';

function svc(): SupabaseClient {
  const url = process.env.SUPABASE_URL ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  if (url !== ORIGIN || !service || !anon) throw new Error('local supabase env missing');
  return createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
}

function guard(page: Page) {
  page.on('request', (req) => {
    let url: URL;
    try {
      url = new URL(req.url());
    } catch {
      throw new Error('bad request url');
    }
    const web =
      url.protocol === 'http:' ||
      url.protocol === 'https:' ||
      url.protocol === 'ws:' ||
      url.protocol === 'wss:';
    if (!web) return;
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')
      throw new Error(`off-host ${url.hostname}`);
    if (url.port !== '38403' && url.port !== String(gate.apiPort))
      throw new Error(`off-port ${url.port || 'empty'}`);
  });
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
  const client = createClient(ORIGIN, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session)
    throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
  return signed.data.session.refresh_token;
}

async function call(page: Page, method: string, path: string, body: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const refreshed = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const session = (await refreshed.json()) as { access_token?: string };
      const token = session.access_token ?? '';
      if (refreshed.status !== 200 || !token) return { status: refreshed.status, id: '' };
      const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === null ? {} : { 'content-type': 'application/json' }),
        },
        body: body === null ? undefined : JSON.stringify(body),
      });
      let id = '';
      if (res.status !== 204) {
        const data = (await res.json().catch(() => null)) as { id?: unknown } | null;
        if (data && typeof data.id === 'string') id = data.id;
      }
      return { status: res.status, id };
    },
    { method, path, body },
  );
}

async function expectMissing(page: Page, scope: string) {
  const box = page.locator(scope);
  await expect(box.locator('[data-copy-key="common.not_found"]')).toHaveText(
    COPY['common.not_found'],
  );
  await expect(box.locator('[data-cell="S39"]')).toBeVisible();
  await expect(box.locator('[data-copy-key="common.loading"]')).toHaveCount(0);
  await expect(box.getByTestId('detail-back')).toBeVisible();
}

async function sweep(db: SupabaseClient, userId: string) {
  for (const table of ['invite_whitelist', 'otp_send_log', 'otp_verify_attempt'] as const) {
    const { error } = await db.from(table).delete().like('email', `${PREFIX}%@example.test`);
    if (error) throw new Error(`cleanup ${table} ${error.code ?? 'failed'}`);
  }
  const drop = async (id: string) => {
    const deleted = await db.auth.admin.deleteUser(id);
    if (deleted.error) throw new Error(`deleteUser ${deleted.error.code ?? 'failed'}`);
  };
  if (userId) await drop(userId);
  for (let pageNo = 1; pageNo <= 5; pageNo += 1) {
    const listed = await db.auth.admin.listUsers({ page: pageNo, perPage: 200 });
    if (listed.error) throw new Error('list users failed');
    for (const user of listed.data.users) {
      const mail = user.email?.toLowerCase() ?? '';
      if (mail.startsWith(PREFIX) && mail.endsWith('@example.test') && user.id !== userId) {
        await drop(user.id);
      }
    }
    if (listed.data.users.length < 200) break;
  }
}

test('删除后的岗位卡、读书和对话刷新显示 common.not_found', async ({ page }) => {
  test.setTimeout(180_000);
  guard(page);
  const db = svc();
  const email = `${PREFIX}${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}@example.test`;
  const password = `Pw-${crypto.randomUUID()}`;
  let userId = '';
  try {
    const invited = await db.from('invite_whitelist').insert({ email, note: 'T84-03' });
    if (invited.error) throw new Error(`whitelist ${invited.error.code ?? 'insert'}`);
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user)
      throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
    userId = created.data.user.id;
    const profile = await db.from('profile').insert({
      id: userId,
      email,
      status: 'active',
      onboarded: true,
      agreed_terms_version: '2026-10-v1',
      agreed_at: new Date().toISOString(),
    });
    if (profile.error) throw new Error(`profile ${profile.error.code ?? 'insert'}`);
    await adopt(page, await signIn(email, password));

    const card = await call(page, 'POST', '/api/v1/job-cards', { jd_text: JD });
    expect(card.status).toBe(201);
    expect(card.id).not.toBe('');
    expect((await call(page, 'DELETE', `/api/v1/job-cards/${card.id}`, null)).status).toBe(204);
    await page.addInitScript((id) => {
      sessionStorage.setItem('laoji.prep.card', id);
    }, card.id);
    await page.goto('/prep');
    await expectMissing(page, '[data-testid="prep-stage"]');
    await page.reload();
    await expectMissing(page, '[data-testid="prep-stage"]');

    const reading = await call(page, 'POST', '/api/v1/conversations', {
      type: 'reading',
      book_title: 't8403书',
    });
    expect(reading.status).toBe(201);
    expect(reading.id).not.toBe('');
    expect((await call(page, 'DELETE', `/api/v1/conversations/${reading.id}`, null)).status).toBe(
      204,
    );
    await page.goto(`/reading?c=${reading.id}`);
    await expectMissing(page, '[data-page="P13"]');
    await page.reload();
    await expectMissing(page, '[data-page="P13"]');

    const chat = await call(page, 'POST', '/api/v1/conversations', { type: 'chat' });
    expect(chat.status).toBe(201);
    expect(chat.id).not.toBe('');
    expect((await call(page, 'DELETE', `/api/v1/conversations/${chat.id}`, null)).status).toBe(204);
    await page.goto(`/chat?c=${chat.id}`);
    await expectMissing(page, '[data-page="P12"]');
    await page.reload();
    await expectMissing(page, '[data-page="P12"]');
  } finally {
    await sweep(db, userId);
  }
});
