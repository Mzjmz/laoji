/**
 * T41-04：/settings 登出、access 过期后自动 refresh、refresh 401 回登录。
 * 浏览器 MSW（playwright.config.ts）。登录复用 e2e/helpers/login.ts。
 * 设置页只用 getByRole。请求头加在页面 fetch 上，交给已有的 MSW。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded, OTP } from './helpers/login';
const ARM_KEY = 'laoji:e2e:arm';
const EPOCH_KEY = 'laoji:e2e:epoch';
const LOG_KEY = 'laoji:e2e:log';
/** fe-b-auth：x-mock-scenario=access_expired 时 refresh 返回的 access token。 */
const REFRESHED_ACCESS = 'mock-access-refreshed';
const PROTECTED = ['/knowledge', '/chat', '/settings', '/prep', '/reading'] as const;

type ArmRule = {
  path: string;
  method: string;
  headers: Record<string, string>;
  times?: number;
};

type Hit = { pathname: string; method: string; status: number; auth: string | null };

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function installFetchArm(page: Page) {
  await page.addInitScript(
    ({ armKey, epochKey, logKey }) => {
      type Rule = {
        path: string;
        method: string;
        headers: Record<string, string>;
        times?: number;
      };
      type Row = { pathname: string; method: string; status: number; auth: string | null };
      // 本文件装上时的 epoch。之后写入的 epoch 留给下一次整页加载，避免重载前把一次性 401 用掉。
      const epochAtStart = sessionStorage.getItem(epochKey) || '';
      const readRules = (): Rule[] => {
        try {
          const raw = sessionStorage.getItem(armKey);
          return raw ? (JSON.parse(raw) as Rule[]) : [];
        } catch {
          return [];
        }
      };
      const append = (row: Row) => {
        let rows: Row[] = [];
        try {
          rows = JSON.parse(sessionStorage.getItem(logKey) || '[]') as Row[];
        } catch {
          rows = [];
        }
        rows.push(row);
        sessionStorage.setItem(logKey, JSON.stringify(rows));
      };
      const orig = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((sessionStorage.getItem(epochKey) || '') !== epochAtStart) return orig(input, init);
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        let pathname = rawUrl;
        try {
          pathname = new URL(rawUrl, window.location.origin).pathname;
        } catch {
          pathname = rawUrl;
        }
        const baseHeaders = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        const rules = readRules();
        const index = rules.findIndex(
          (rule) =>
            pathname === rule.path &&
            method === rule.method.toUpperCase() &&
            (rule.times === undefined || rule.times > 0),
        );
        if (index >= 0) {
          const hit = rules[index]!;
          if (hit.times !== undefined) {
            hit.times -= 1;
            sessionStorage.setItem(armKey, JSON.stringify(rules));
          }
          for (const [name, value] of Object.entries(hit.headers)) baseHeaders.set(name, value);
        }
        const res =
          index >= 0
            ? input instanceof Request
              ? await orig(new Request(input, { headers: baseHeaders }))
              : await orig(input, { ...init, headers: baseHeaders })
            : await orig(input, init);
        if (pathname.startsWith('/api/v1/')) {
          append({ pathname, method, status: res.status, auth: baseHeaders.get('authorization') });
        }
        return res;
      }) as typeof window.fetch;
    },
    { armKey: ARM_KEY, epochKey: EPOCH_KEY, logKey: LOG_KEY },
  );
}

/** 规则在下一次整页加载才生效。当前页的包装认的是旧 epoch，不会提前消耗。 */
async function reloadArmed(page: Page, rules: ArmRule[]) {
  await page.evaluate(
    ({ epochKey, armKey, logKey, epoch, rules: next }) => {
      sessionStorage.setItem(epochKey, epoch);
      sessionStorage.setItem(armKey, JSON.stringify(next));
      sessionStorage.removeItem(logKey);
    },
    {
      epochKey: EPOCH_KEY,
      armKey: ARM_KEY,
      logKey: LOG_KEY,
      epoch: `${Date.now()}-${Math.random()}`,
      rules,
    },
  );
  await page.reload();
}

async function readLog(page: Page): Promise<Hit[]> {
  return page.evaluate((logKey) => {
    try {
      return JSON.parse(sessionStorage.getItem(logKey) || '[]') as Hit[];
    } catch {
      return [];
    }
  }, LOG_KEY);
}

async function openSettings(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/settings');
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible();
}

function indexOf(hits: Hit[], pred: (hit: Hit, index: number) => boolean, from = 0): number {
  for (let i = from; i < hits.length; i++) if (pred(hits[i]!, i)) return i;
  return -1;
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('退出登录回到 /login，受保护页再打开仍回登录', async ({ page }) => {
  await loginOnboarded(page);
  await openSettings(page);
  await page.getByRole('button', { name: '退出登录' }).click();
  await page
    .getByRole('dialog', { name: '退出登录' })
    .getByRole('button', { name: '退出登录' })
    .click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
  await expect(page.getByRole('button', { name: '邮箱登录' })).toBeVisible();

  for (const path of PROTECTED) {
    await page.goto(path);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
    await expect(page.getByRole('button', { name: '邮箱登录' })).toBeVisible();
  }
});

test('access token 过期后自动 refresh，设置页不闪退', async ({ page }) => {
  await loginOnboarded(page);
  await openSettings(page);
  await reloadArmed(page, [
    {
      path: '/api/v1/me',
      method: 'GET',
      headers: { 'x-mock-error': 'UNAUTHORIZED' },
      times: 1,
    },
    {
      path: '/api/v1/auth/refresh',
      method: 'POST',
      headers: { 'x-mock-scenario': 'access_expired' },
      times: 1,
    },
  ]);
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible();
  await expect(page.getByRole('region', { name: '今日剩余额度' })).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/settings');
  await expect(page.getByRole('status').filter({ hasText: '登录已过期' })).toHaveCount(0);
  await expect(page.getByText('Unhandled Runtime Error')).toHaveCount(0);
  const hits = await readLog(page);

  const me401 = indexOf(
    hits,
    (hit) => hit.pathname === '/api/v1/me' && hit.method === 'GET' && hit.status === 401,
  );
  const refresh = indexOf(
    hits,
    (hit) => hit.pathname === '/api/v1/auth/refresh' && hit.method === 'POST' && hit.status === 200,
  );
  const me200 = indexOf(
    hits,
    (hit) =>
      hit.pathname === '/api/v1/me' &&
      hit.method === 'GET' &&
      hit.status === 200 &&
      hit.auth === `Bearer ${REFRESHED_ACCESS}`,
    Math.max(refresh, 0),
  );
  expect(me401).toBeGreaterThanOrEqual(0);
  expect(refresh).toBeGreaterThan(me401);
  expect(me200, JSON.stringify(hits)).toBeGreaterThan(refresh);
});

test('refresh 401 回到 /login 并保留 next', async ({ page }) => {
  await loginOnboarded(page);
  await openSettings(page);
  await reloadArmed(page, [
    {
      path: '/api/v1/me',
      method: 'GET',
      headers: { 'x-mock-error': 'UNAUTHORIZED' },
      times: 1,
    },
    {
      path: '/api/v1/auth/refresh',
      method: 'POST',
      headers: { 'x-mock-scenario': 'refresh_unauthorized' },
      times: 1,
    },
  ]);
  await expect(page.getByRole('button', { name: '邮箱登录' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: '登录已过期，请重新登录' }),
  ).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
  const hits = await readLog(page);
  const me401 = indexOf(
    hits,
    (hit) => hit.pathname === '/api/v1/me' && hit.method === 'GET' && hit.status === 401,
  );
  const refresh401 = indexOf(
    hits,
    (hit) => hit.pathname === '/api/v1/auth/refresh' && hit.method === 'POST' && hit.status === 401,
  );
  expect(me401).toBeGreaterThanOrEqual(0);
  expect(refresh401).toBeGreaterThan(me401);
  expect(new URL(page.url()).searchParams.get('next')).toBe('/settings');
});

test('外站 next 登录后落在 /knowledge', async ({ page }) => {
  await page.goto('/login?next=https://evil.com');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  const send = dialog.getByTestId('send-code');
  await expect(send).toHaveText('获取验证码');
  await send.click();
  await expect(send).toHaveText(/\d+s 后重发/);
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/knowledge');
  expect(new URL(page.url()).hostname).not.toBe('evil.com');
  expect(page.url()).not.toContain('evil.com');
});
