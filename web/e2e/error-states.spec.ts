/**
 * T41-07：/knowledge、/knowledge/search、/chat、/settings/export 各验一次错误态。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。失败只加在页面 fetch 上，不改业务 src。
 * 网络中断：直接拒绝 fetch。服务端错误：x-mock-error。
 * 对话的断流走 fe-b-chat 的 x-chat-scenario=interrupt（只发 delta，不 done）。
 * x-mock-scenario 会把 POST /messages 让给 FE-A，落不下 interrupted 消息。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';
import { openSettings } from './helpers/shell';

const SEEDED_TITLE = '星型模型和雪花模型的区别';
const QUESTION = '网络断一下';
const STREAM_REPLY = '这是通用对话，不引用知识库条目。';

/** 可见文字里的裸错误码或英文堆栈。附录 F 中文不命中。 */
const BARE =
  /INTERNAL_ERROR|NOT_FOUND|VALIDATION_ERROR|AI_UPSTREAM_ERROR|AI_TIMEOUT|\bINTERRUPTED\b|TypeError|Failed to fetch|SyntaxError|Unhandled/i;

type ErrArm = {
  urlIncludes: string;
  method: string;
  headers?: Record<string, string>;
  /** 不发出请求，模拟网络中断。 */
  network?: boolean;
  /** 命中这么多次后卸掉。不写则一直生效。 */
  times?: number;
};

declare global {
  interface Window {
    __laojiErrArm?: ErrArm[];
  }
}

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    window.__laojiErrArm = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const rules = window.__laojiErrArm ?? [];
      const hit = rules.find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (!hit) return orig(input, init);
      if (typeof hit.times === 'number') {
        hit.times -= 1;
        if (hit.times <= 0) window.__laojiErrArm = rules.filter((rule) => rule !== hit);
      }
      if (hit.network) return Promise.reject(new TypeError('Failed to fetch'));
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const [key, value] of Object.entries(hit.headers ?? {})) headers.set(key, value);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ErrArm[]) {
  await page.evaluate((next) => {
    window.__laojiErrArm = next;
  }, rules);
}

async function disarm(page: Page) {
  await arm(page, []);
}

async function expectNoBare(root: Locator) {
  expect(await root.innerText()).not.toMatch(BARE);
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('/knowledge 网络中断显示 common.load_failed，重试后恢复条目', async ({ page }) => {
  await loginOnboarded(page);
  const card = page.getByTestId('entry-card').filter({ hasText: SEEDED_TITLE });
  await expect(card).toBeVisible();
  await arm(page, [{ urlIncludes: '/api/v1/entries', method: 'GET', network: true }]);
  await page.getByTestId('entry-sort-created_desc').click();
  const failed = page.getByTestId('entries-failed');
  await expect(failed.locator('[data-copy-key="common.load_failed"]')).toHaveText(
    COPY['common.load_failed'],
  );
  await expect(failed.getByRole('button', { name: '重试' })).toBeVisible();
  await expectNoBare(page.locator('[data-page="P04"]'));
  await disarm(page);
  await failed.getByRole('button', { name: '重试' }).click();
  await expect(card).toBeVisible();
  await expect(page.getByTestId('entries-failed')).toHaveCount(0);
  await expect(page.locator('[data-page="P04"] [data-copy-key="common.load_failed"]')).toHaveCount(
    0,
  );
});

test('/knowledge/search 服务端错误显示 common.load_failed，重试后恢复结果', async ({ page }) => {
  await loginOnboarded(page);
  await page.getByTestId('to-search').click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
  await arm(page, [
    {
      urlIncludes: '/api/v1/search',
      method: 'POST',
      headers: { 'x-mock-error': 'INTERNAL_ERROR' },
    },
  ]);
  const first = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/search') && response.request().method() === 'POST',
  );
  await page.getByTestId('search-input').fill('星型');
  await page.getByTestId('search-submit').click();
  const denied = await first;
  expect(denied.status()).toBe(500);
  expect(denied.request().headers()['x-mock-error']).toBe('INTERNAL_ERROR');
  const failed = page.locator('[data-page="P07"] [data-copy-key="common.load_failed"]');
  await expect(failed).toHaveText(COPY['common.load_failed']);
  await expect(
    page.locator('[data-page="P07"]').getByRole('button', { name: '重试' }),
  ).toBeVisible();
  await expectNoBare(page.locator('[data-page="P07"]'));
  await disarm(page);
  const again = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/search') && response.request().method() === 'POST',
  );
  await page.locator('[data-page="P07"]').getByRole('button', { name: '重试' }).click();
  const recovered = await again;
  expect(recovered.ok()).toBe(true);
  expect(recovered.request().headers()['x-mock-error']).toBeUndefined();
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await expect(page.getByRole('link', { name: SEEDED_TITLE })).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test('/chat 网络中断显示 qa.interrupted，重试后恢复回复', async ({ page }) => {
  await loginOnboarded(page);
  await page.getByRole('link', { name: '对话' }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await expect(page.getByTestId('composer')).toBeEnabled();
  await arm(page, [
    {
      urlIncludes: '/messages',
      method: 'POST',
      headers: { 'x-chat-scenario': 'interrupt' },
      times: 1,
    },
  ]);
  const first = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/messages'),
  );
  await page.getByTestId('composer').fill(QUESTION);
  await page.getByRole('button', { name: '发送' }).click();
  const broken = await first;
  expect(broken.ok()).toBe(true);
  expect(broken.request().headers()['x-chat-scenario']).toBe('interrupt');
  const copy = page.locator('[data-copy-key="qa.interrupted"]');
  await expect(copy).toHaveText(COPY['qa.interrupted']);
  await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
  await expectNoBare(page.locator('[data-page="P12"]'));
  const second = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/messages'),
  );
  await page.getByRole('button', { name: '重试' }).click();
  const recovered = await second;
  expect(recovered.ok()).toBe(true);
  expect(recovered.request().headers()['x-chat-scenario']).toBeUndefined();
  const body = recovered.request().postDataJSON() as { content?: string; retry_of?: string };
  expect(body.content).toBe(QUESTION);
  expect(typeof body.retry_of).toBe('string');
  expect(new TextDecoder().decode(await recovered.body())).toContain('event: done');
  const bubble = page.locator('article[data-role="assistant"]').filter({ hasText: STREAM_REPLY });
  await expect(bubble).toBeVisible();
  await expect(bubble.locator('[data-copy-key="qa.interrupted"]')).toHaveCount(0);
});

test('/settings/export 服务端错误显示 common.error，再次导出后错误消失', async ({ page }) => {
  await loginOnboarded(page);
  await openSettings(page);
  await page.getByRole('link', { name: '数据导出' }).click();
  const panel = page.getByRole('region', { name: '数据导出' });
  await expect(panel.getByRole('heading', { name: '数据导出' })).toBeVisible();
  const button = panel.getByRole('button', { name: '导出' });
  await expect(button).toBeEnabled();
  await arm(page, [
    {
      urlIncludes: '/api/v1/exports',
      method: 'POST',
      headers: { 'x-mock-error': 'INTERNAL_ERROR' },
      times: 1,
    },
  ]);
  const first = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/exports') && response.request().method() === 'POST',
  );
  await button.click();
  const denied = await first;
  expect(denied.status()).toBe(500);
  expect(denied.request().headers()['x-mock-error']).toBe('INTERNAL_ERROR');
  const alert = panel.locator('[data-copy-key="common.error"]');
  await expect(alert).toHaveText(COPY['common.error']);
  await expect(button).toBeEnabled();
  await expectNoBare(panel);
  await disarm(page);
  const again = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/exports') && response.request().method() === 'POST',
  );
  await button.click();
  const recovered = await again;
  expect(recovered.ok()).toBe(true);
  expect(recovered.request().headers()['x-mock-error']).toBeUndefined();
  await expect(panel.locator('[data-copy-key="common.error"]')).toHaveCount(0);
  await expect(button).toBeEnabled();
  await expect(panel.getByRole('heading', { name: '数据导出' })).toBeVisible();
});
