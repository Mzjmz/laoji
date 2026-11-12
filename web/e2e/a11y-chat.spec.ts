/**
 * T41-10：/chat 可访问名称、流式回复区 aria-live、有帮助/没有帮助 aria-pressed、Enter / Shift+Enter。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。选择器与 chat-quota.spec.ts 一致。
 * 流式响应在页面 fetch 里暂停，才能看见回复区；Playwright 不代发。
 */
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const STREAM_REPLY = '这是通用对话，不引用知识库条目。';
const MESSAGES = /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/;

type HoldWindow = Window & {
  __holdChatStream?: boolean;
  __releaseChatStream?: () => void;
};

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function installStreamHold(page: Page) {
  await page.addInitScript(() => {
    const w = window as HoldWindow;
    let release: (() => void) | null = null;
    w.__holdChatStream = false;
    w.__releaseChatStream = () => {
      const done = release;
      release = null;
      done?.();
    };
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let path = raw;
      try {
        path = new URL(raw, window.location.origin).pathname;
      } catch {
        path = raw;
      }
      const pending = orig(input, init);
      if (
        w.__holdChatStream &&
        method === 'POST' &&
        /\/api\/v1\/conversations\/[^/]+\/messages$/.test(path)
      ) {
        return new Promise((resolve, reject) => {
          release = () => pending.then(resolve, reject);
        });
      }
      return pending;
    }) as typeof window.fetch;
  });
}

async function openChat(page: Page) {
  await page.getByRole('link', { name: '对话' }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await expect(page.getByTestId('composer')).toBeEnabled();
}

function messagesResponse(page: Page) {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && MESSAGES.test(response.url()),
    { timeout: 20_000 },
  );
}

async function releaseStream(page: Page) {
  await page.evaluate(() => {
    const w = window as HoldWindow;
    w.__releaseChatStream?.();
    w.__holdChatStream = false;
  });
}

test.beforeEach(async ({ page }) => {
  await installStreamHold(page);
});

test('输入框和发送按钮有可访问名称，Shift+Enter 换行，Enter 发送', async ({ page }) => {
  await loginOnboarded(page);
  await openChat(page);

  const composer = page.getByTestId('composer');
  await expect(composer).toHaveAccessibleName('继续说…');
  await expect(page.getByRole('button', { name: '发送' })).toHaveAccessibleName('发送');

  await composer.fill('第一行');
  const leaked = page
    .waitForRequest((req) => req.method() === 'POST' && MESSAGES.test(req.url()), {
      timeout: 1_000,
    })
    .then(
      () => true,
      () => false,
    );
  await composer.press('Shift+Enter');
  await expect(composer).toHaveValue('第一行\n');
  expect(await leaked).toBe(false);
  await expect(page.locator('article[data-role="user"]')).toHaveCount(0);

  const pending = messagesResponse(page);
  await composer.press('Enter');
  expect((await pending).ok()).toBe(true);
  await expect(page.locator('article[data-role="assistant"]')).toContainText(STREAM_REPLY);
  await expect(page.locator('article[data-role="user"]')).toContainText('第一行');
});

test('流式回复区 aria-live=polite，有帮助和没有帮助有名称与 aria-pressed', async ({ page }) => {
  await loginOnboarded(page);
  await openChat(page);
  await page.evaluate(() => {
    (window as HoldWindow).__holdChatStream = true;
  });

  const composer = page.getByTestId('composer');
  await composer.fill('检查点怎么做');
  const pending = messagesResponse(page);
  await page.getByRole('button', { name: '发送' }).click();
  const live = page.getByTestId('organizing');
  try {
    await expect(live).toBeVisible();
    await expect(live).toHaveAttribute('aria-live', 'polite');
  } finally {
    await releaseStream(page);
  }
  expect((await pending).ok()).toBe(true);

  const bubble = page.locator('article[data-role="assistant"]');
  await expect(bubble).toContainText(STREAM_REPLY);
  const up = bubble.getByRole('button', { name: '有帮助', exact: true });
  const down = bubble.getByRole('button', { name: '没有帮助', exact: true });
  await expect(up).toHaveAccessibleName('有帮助');
  await expect(down).toHaveAccessibleName('没有帮助');
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  await expect(down).toHaveAttribute('aria-pressed', 'false');

  await up.click();
  await expect(up).toHaveAttribute('aria-pressed', 'true');
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await down.click();
  await expect(down).toHaveAttribute('aria-pressed', 'true');
  await expect(up).toHaveAttribute('aria-pressed', 'false');
});
