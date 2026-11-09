/**
 * T85-03 本机验收（只写不跑）：复用 ask-fixture 的整理夹具。
 * 启动时设 ORGANIZE_DELAY_MS=3000，夹具对「整理成 JSON」延迟 3 秒。
 * 挂在 playwright.local-ask.config.ts。不在本单执行，不连 3001。
 * 点「AI 整理此条目」后 1 秒内出现 organize.running，完成后出现对比视图。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { COPY } from '@/lib/generated/error-map';

const LABEL = '合成结果，只验证接线';
const TITLE = 'T8503-整理进行中';
/** 不写死试用口；SUPABASE_URL 须为隔离门禁 561xx。5532x 直接拒绝。 */
function requireOrigin(): string {
  const url = (process.env.SUPABASE_URL ?? '').trim();
  if (!url) throw new Error('SUPABASE_URL missing');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('refuse url');
  }
  const host = parsed.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('refuse host');
  const port = Number(parsed.port);
  if ([55321, 55322, 55323, 55324].includes(port)) throw new Error('refuse trial port');
  if (!(port >= 56100 && port <= 56999)) throw new Error('refuse port');
  return url.replace(/\/$/, '');
}

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');
test.skip(
  () => process.env.ORGANIZE_DELAY_MS !== '3000',
  '需要 ORGANIZE_DELAY_MS=3000。T85-03 只写不跑。',
);

function svc(): SupabaseClient {
  const ORIGIN = requireOrigin();
  const url = process.env.SUPABASE_URL ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  if (url !== ORIGIN || !service || !anon) throw new Error('local supabase env missing');
  return createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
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
  const pending = page.waitForResponse((res) => isPost(res, /^\/api\/v1\/me\/onboarding$/));
  await confirm.click();
  expect((await pending).ok()).toBe(true);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

test('整理夹具延迟 3 秒时，1 秒内出现 organize.running，完成后打开对比', async ({ page }) => {
  const db = svc();
  const anon = process.env.SUPABASE_ANON_KEY ?? '';
  const email = `t8503.${crypto.randomUUID()}@example.com`;
  const password = `Pw-${crypto.randomUUID()}`;
  let userId = '';
  try {
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error('createUser failed');
    userId = created.data.user.id;
    const profile = await db.from('profile').insert({
      id: userId,
      email,
      status: 'active',
      onboarded: false,
      agreed_terms_version: '2026-10-v1',
      agreed_at: new Date().toISOString(),
    });
    if (profile.error) throw new Error(`profile ${profile.error.code}`);
    const client = createClient(requireOrigin(), anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signed = await client.auth.signInWithPassword({ email, password });
    if (signed.error || !signed.data.session) throw new Error('signIn failed');
    await adopt(page, signed.data.session.refresh_token);
    await page.goto('/knowledge');
    await onboard(page);
    await page.getByTestId('space-item').filter({ hasText: '数据开发' }).click();
    await page.getByTestId('open-drawer').click();
    const drawer = page.locator('[data-page="P06-drawer"]');
    await drawer.getByTestId('drawer-space').selectOption({ label: '数据开发' });
    await drawer.getByTestId('drawer-category').selectOption({ label: 'SQL' });
    await drawer.getByTestId('drawer-title').fill(TITLE);
    await drawer.getByTestId('drawer-text').fill(`${TITLE}\n待整理`);
    const createdEntry = page.waitForResponse((res) => isPost(res, /^\/api\/v1\/entries$/));
    await page.getByTestId('direct-save').click();
    expect((await createdEntry).status()).toBe(201);
    await page.getByRole('link', { name: TITLE }).click();
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    const button = page.getByTestId('organize-entry');
    await expect(button).toBeEnabled();
    await button.click();
    const running = page.locator('[data-copy-key="organize.running"]');
    await expect(running).toBeVisible({ timeout: 1_000 });
    await expect(running).toHaveText(COPY['organize.running']);
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('dialog', { name: 'AI 整理此条目' })).toBeVisible();
    await expect(page.locator('[data-page="P06-compare"]')).toBeVisible();
    await expect(page.locator('[data-page="P06-compare"]')).toContainText(LABEL);
    await expect(running).toHaveCount(0);
  } finally {
    if (userId) {
      await db.auth.admin.deleteUser(userId);
    }
  }
});
