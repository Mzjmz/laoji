/**
 * T47-03：登录错误态。浏览器 MSW，只在 Chromium 上跑。
 * 发码冷却用页面时钟和请求头 x-mock-now，不真等 60 秒。
 * 验证码过期用 x-mock-scenario=otp_expired。同 IP 第 21 次由 fe-b-auth 计数。
 * S37：disabled@example.com 的发码和校验都由 fe-b-auth 返回 403 ACCOUNT_DISABLED。
 * 不改业务 src，不加可见文案。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { t } from '@/lib/i18n';
import { openEmailDialog, OTP } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '登录错误态只在 Chromium 上跑');

type AuthArm = { otpNow?: boolean; verifyScenario?: string };

declare global {
  interface Window {
    __laojiAuthArm?: AuthArm;
  }
}

function waitOtp(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/auth/otp') && response.request().method() === 'POST',
  );
}

function waitVerify(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/auth/verify') && response.request().method() === 'POST',
  );
}

function watchAuth(page: Page): string[] {
  const hits: string[] = [];
  page.on('request', (request) => {
    if (!request.url().includes('/api/v1/auth/')) return;
    hits.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return hits;
}

/** 只给发码补时钟、给校验补场景。其它请求原样发出。 */
async function installAuthArm(page: Page) {
  await page.addInitScript(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let pathname = raw;
      try {
        pathname = new URL(raw, window.location.origin).pathname;
      } catch {
        pathname = raw;
      }
      const arm = window.__laojiAuthArm;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      let changed = false;
      if (arm?.otpNow && method === 'POST' && pathname.endsWith('/auth/otp')) {
        headers.set('x-mock-now', String(Date.now()));
        changed = true;
      }
      if (arm?.verifyScenario && method === 'POST' && pathname.endsWith('/auth/verify')) {
        headers.set('x-mock-scenario', arm.verifyScenario);
        changed = true;
      }
      if (!changed) return orig(input, init);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, value: AuthArm) {
  await page.evaluate((next) => {
    window.__laojiAuthArm = next;
  }, value);
}

test('AC-01-1 未勾协议无请求，提示 auth.terms_required', async ({ page }) => {
  const hits = watchAuth(page);
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('email-login').click();
  const alert = page.locator('[data-copy-key="auth.terms_required"]');
  await expect(alert).toHaveText(t('auth.terms_required'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(hits).toEqual([]);

  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('send-code')).toBeEnabled();
  await dialog.getByTestId('terms').uncheck();
  await dialog.getByTestId('send-code').click();
  await expect(dialog.locator('[data-copy-key="auth.terms_required"]')).toHaveText(
    t('auth.terms_required'),
  );
  expect(hits).toEqual([]);
});

test('AC-01-2 邮箱不合法提示 auth.email_invalid，不发请求', async ({ page }) => {
  const hits = watchAuth(page);
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('abc@');
  await dialog.getByTestId('send-code').click();
  await expect(dialog.locator('[data-copy-key="auth.email_invalid"]')).toHaveText(
    t('auth.email_invalid'),
  );
  await expect(dialog.locator('[data-copy-key="auth.not_invited"]')).toHaveCount(0);
  expect(hits).toEqual([]);
});

test('AC-01-4 同邮箱当天第 11 次发码提示 auth.rate_limited', async ({ page }) => {
  await installAuthArm(page);
  await page.clock.install({ time: new Date('2026-10-23T04:00:00Z') });
  await page.goto('/login');
  await page.clock.runFor(3_000);
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  const send = dialog.getByTestId('send-code');
  await expect(send).toBeEnabled();
  await dialog.getByTestId('email').fill('new@example.com');
  await arm(page, { otpNow: true });

  for (let i = 0; i < 10; i++) {
    const pending = waitOtp(page);
    await send.click();
    const res = await pending;
    expect(res.status(), `第 ${i + 1} 次`).toBe(204);
    await page.clock.runFor(0);
    await expect(send).toBeDisabled();
    await page.clock.fastForward(61_000);
    await expect(send).toBeEnabled();
  }

  const pending = waitOtp(page);
  await send.click();
  const blocked = await pending;
  expect(blocked.status()).toBe(429);
  expect(blocked.request().headers()['x-mock-now']).toMatch(/^\d+$/);
  expect(await blocked.json()).toMatchObject({
    code: 'RATE_LIMITED',
    details: { scope: 'email_daily' },
  });
  await expect(dialog.locator('[data-copy-key="auth.rate_limited"]')).toHaveText(
    t('auth.rate_limited', { X: 60 }),
  );
  await expect(dialog.locator('[data-cell="S27"]')).toBeVisible();
});

test('AC-01-5 验证码过期提示 auth.code_expired', async ({ page }) => {
  await installAuthArm(page);
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('new@example.com');
  const sent = waitOtp(page);
  await dialog.getByTestId('send-code').click();
  expect((await sent).status()).toBe(204);
  await arm(page, { verifyScenario: 'otp_expired' });
  await dialog.getByTestId('code').fill(OTP);
  const pending = waitVerify(page);
  await dialog.getByTestId('submit').click();
  const res = await pending;
  expect(res.status()).toBe(400);
  expect(res.request().headers()['x-mock-scenario']).toBe('otp_expired');
  expect(await res.json()).toMatchObject({
    code: 'OTP_EXPIRED',
    details: { reason: 'expired' },
  });
  const alert = dialog.locator('[data-copy-key="auth.code_expired"]');
  await expect(alert).toHaveText(t('auth.code_expired'));
  await expect(dialog.getByTestId('code')).toHaveValue('');
  const again = dialog.getByTestId('send-code');
  await expect(again).toHaveText('重新获取');
  await expect(again).toBeEnabled();
  await expect(page.locator('[data-page="P03"], [data-page="P04"]')).toHaveCount(0);
});

test('AC-01-6 第 1–4 次 auth.code_wrong，第 6 次正确码仍失效', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('new@example.com');
  const sent = waitOtp(page);
  await dialog.getByTestId('send-code').click();
  expect((await sent).status()).toBe(204);
  const code = dialog.getByTestId('code');
  const submit = dialog.getByTestId('submit');
  await code.fill('000000');
  await expect(submit).toBeEnabled();

  for (const n of [4, 3, 2, 1]) {
    const pending = waitVerify(page);
    await submit.click();
    const res = await pending;
    expect(res.status()).toBe(400);
    expect(await res.json()).toMatchObject({
      code: 'OTP_INVALID',
      details: { remaining_attempts: n },
    });
    await expect(dialog.locator('[data-copy-key="auth.code_wrong"]')).toHaveText(
      t('auth.code_wrong', { n }),
    );
  }

  const fifth = waitVerify(page);
  await submit.click();
  const invalidated = await fifth;
  expect(invalidated.status()).toBe(400);
  expect(await invalidated.json()).toMatchObject({
    code: 'OTP_EXPIRED',
    details: { reason: 'invalidated' },
  });
  await expect(dialog.locator('[data-copy-key="auth.code_invalidated"]')).toHaveText(
    t('auth.code_invalidated'),
  );
  await expect(code).toHaveValue('');

  await code.fill(OTP);
  await expect(submit).toBeEnabled();
  const sixth = waitVerify(page);
  await submit.click();
  const still = await sixth;
  expect(still.status()).toBe(400);
  expect(await still.json()).toMatchObject({
    code: 'OTP_EXPIRED',
    details: { reason: 'invalidated' },
  });
  await expect(dialog.locator('[data-copy-key="auth.code_invalidated"]')).toHaveText(
    t('auth.code_invalidated'),
  );
  await expect(page.locator('[data-page="P03"], [data-page="P04"]')).toHaveCount(0);
});

/** 置灰后再点。disabled 按钮的强制点击不应再发出登录请求。 */
async function expectNoFurtherAuthPost(page: Page, click: () => Promise<void>) {
  const leaked = page
    .waitForRequest(
      (req) =>
        req.method() === 'POST' &&
        /\/api\/v1\/auth\/(otp|verify)$/.test(new URL(req.url()).pathname),
      { timeout: 1_000 },
    )
    .then(
      () => true,
      () => false,
    );
  await click();
  expect(await leaked).toBe(false);
}

test('S37 发码停用显示 auth.account_disabled，按钮置灰且不再请求', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('disabled@example.com');
  const pending = waitOtp(page);
  await dialog.getByTestId('send-code').click();
  const denied = await pending;
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'ACCOUNT_DISABLED' });
  const alert = dialog.locator('[data-copy-key="auth.account_disabled"]');
  await expect(alert).toHaveText(t('auth.account_disabled'));
  await expect(dialog.locator('[data-cell="S37"]')).toBeVisible();
  const send = dialog.getByTestId('send-code');
  const submit = dialog.getByTestId('submit');
  await expect(send).toBeDisabled();
  await expect(submit).toBeDisabled();
  await expect(page.locator('[data-page="P03"], [data-page="P04"]')).toHaveCount(0);
  await expectNoFurtherAuthPost(page, async () => {
    await send.click({ force: true });
    await submit.click({ force: true });
  });
});

test('S37 校验停用显示 auth.account_disabled，按钮置灰且不再请求', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('new@example.com');
  const sent = waitOtp(page);
  await dialog.getByTestId('send-code').click();
  expect((await sent).status()).toBe(204);
  await expect(dialog.getByTestId('send-code')).toHaveText(/\d+s 后重发/);
  await dialog.getByTestId('email').fill('disabled@example.com');
  await dialog.getByTestId('code').fill(OTP);
  const pending = waitVerify(page);
  await dialog.getByTestId('submit').click();
  const denied = await pending;
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'ACCOUNT_DISABLED' });
  const alert = dialog.locator('[data-copy-key="auth.account_disabled"]');
  await expect(alert).toHaveText(t('auth.account_disabled'));
  await expect(dialog.locator('[data-cell="S37"]')).toBeVisible();
  const send = dialog.getByTestId('send-code');
  const submit = dialog.getByTestId('submit');
  await expect(send).toBeDisabled();
  await expect(submit).toBeDisabled();
  await expect(page.locator('[data-page="P03"], [data-page="P04"]')).toHaveCount(0);
  await expectNoFurtherAuthPost(page, async () => {
    await send.click({ force: true });
    await submit.click({ force: true });
  });
});

test('AC-01-10 白名单外按格式、频控、邀请名单的顺序校验', async ({ page }) => {
  const hits = watchAuth(page);
  const dialog = await openEmailDialog(page);
  const email = dialog.getByTestId('email');
  const send = dialog.getByTestId('send-code');

  await email.fill('abc@');
  await send.click();
  await expect(dialog.locator('[data-copy-key="auth.email_invalid"]')).toHaveText(
    t('auth.email_invalid'),
  );
  expect(hits).toEqual([]);

  await email.fill('outsider@example.com');
  const invited = waitOtp(page);
  await send.click();
  const denied = await invited;
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'NOT_INVITED' });
  await expect(dialog.locator('[data-cell="S25"]')).toHaveAttribute(
    'data-copy-key',
    'auth.not_invited',
  );
  await expect(dialog.locator('[data-copy-key="auth.not_invited"]')).toHaveText(
    t('auth.not_invited'),
  );

  const limited = waitOtp(page);
  await send.click();
  const blocked = await limited;
  expect(blocked.status()).toBe(429);
  expect(await blocked.json()).toMatchObject({
    code: 'RATE_LIMITED',
    details: { scope: 'cooldown' },
  });
  await expect(dialog.locator('[data-copy-key="auth.rate_limited"]')).toHaveText(
    t('auth.rate_limited', { X: 1 }),
  );
  await expect(dialog.locator('[data-copy-key="auth.not_invited"]')).toHaveCount(0);
});

test('AC-01-11 发送失败提示 auth.send_failed，按钮为重新获取', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill('sendfail@example.com');
  const send = dialog.getByTestId('send-code');
  const first = waitOtp(page);
  await send.click();
  const failed = await first;
  expect(failed.status()).toBe(502);
  expect(await failed.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });
  await expect(dialog.locator('[data-copy-key="auth.send_failed"]')).toHaveText(
    t('auth.send_failed'),
  );
  await expect(dialog.locator('[data-cell="S26"]')).toBeVisible();
  await expect(send).toHaveText('重新获取');
  await expect(send).toBeEnabled();

  const second = waitOtp(page);
  await send.click();
  const again = await second;
  expect(again.status()).toBe(502);
  expect(await again.json()).toMatchObject({ code: 'EMAIL_SEND_FAILED' });
  await expect(send).toHaveText('重新获取');
  await expect(send).toBeEnabled();
  await expect(dialog.locator('[data-copy-key="auth.rate_limited"]')).toHaveCount(0);
});

test('AC-02-0 邮箱是主按钮，微信带即将开放', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/login');
  const email = page.getByTestId('email-login');
  const wechat = page.getByTestId('wechat-login');
  await expect(email).toBeVisible();
  await expect(email).toHaveText('邮箱登录');
  await expect(email).toHaveClass(/bg-primary/);
  await expect(email).toHaveClass(/w-full/);
  await expect(wechat).toHaveClass(/shadow-emboss-raised/);
  await expect(wechat).toHaveClass(/w-full/);
  await expect(wechat).not.toHaveClass(/bg-primary/);
  const soon = wechat.locator('[data-copy-key="prep.coming_soon"]');
  await expect(soon).toHaveText(t('prep.coming_soon'));
  await expect(wechat).toContainText('即将开放');
});

test('AC-02-1 微信即将开放不提示协议，也不发登录请求', async ({ page }) => {
  const hits = watchAuth(page);
  await page.goto('/login');
  const wechat = page.getByTestId('wechat-login');
  await expect(wechat).toBeVisible();
  await wechat.click();
  const toast = page.locator('[data-copy-key="auth.wechat_soon"]');
  await expect(toast).toHaveText(t('auth.wechat_soon'));
  await expect(page.locator('[data-copy-key="auth.terms_required"]')).toHaveCount(0);

  await page.getByTestId('terms').check();
  await wechat.click();
  await expect(toast).toHaveText(t('auth.wechat_soon'));
  await expect(page.locator('[data-copy-key="auth.terms_required"]')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(hits).toEqual([]);
});

test('AC-G-10 同一 IP 第 21 次发码提示 auth.rate_limited', async ({ page }) => {
  test.setTimeout(90_000);
  const dialog = await openEmailDialog(page);
  const email = dialog.getByTestId('email');
  const send = dialog.getByTestId('send-code');

  for (let i = 0; i < 20; i++) {
    await email.fill(`u${i}@example.com`);
    const pending = waitOtp(page);
    await send.click();
    const res = await pending;
    expect(res.status(), `第 ${i + 1} 次`).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'NOT_INVITED' });
  }
  await expect(dialog.locator('[data-copy-key="auth.not_invited"]')).toBeVisible();

  await email.fill('u20@example.com');
  const pending = waitOtp(page);
  await send.click();
  const blocked = await pending;
  expect(blocked.status()).toBe(429);
  expect(await blocked.json()).toMatchObject({
    code: 'RATE_LIMITED',
    details: { scope: 'ip_hourly' },
  });
  await expect(dialog.locator('[data-copy-key="auth.rate_limited"]')).toHaveText(
    t('auth.rate_limited', { X: 60 }),
  );
  await expect(dialog.locator('[data-copy-key="auth.not_invited"]')).toHaveCount(0);
});
