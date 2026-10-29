/**
 * T39-02：/chat 发问、流式回复、点赞/点踩（qa_feedback），以及配额。
 * 浏览器 MSW（playwright.config.ts）。登录步骤内联；T39-01 的 e2e/helpers/login.ts 尚未存在。
 * 请求头只加在页面 fetch 上，交给已有的 MSW，Playwright 不代发、不改业务 src。
 */
import { expect, test, type Page, type Request } from '@playwright/test';

const OTP = '123456';
const QUESTION = '检查点怎么做';
const STREAM_REPLY = '这是通用对话，不引用知识库条目。';
/** 附录 F quota.warn80，{功能}=问答，n = 50 − 40。 */
const WARN80 = '今天的问答还剩 10 次，明天 0 点恢复';
/** 附录 F quota.exhausted，{功能}=问答。 */
const EXHAUSTED = '今天的问答次数用完了，明天 0 点（北京时间）恢复';

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };

declare global {
  interface Window {
    __laojiArm?: ArmRule[];
  }
}

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    window.__laojiArm = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = (window.__laojiArm ?? []).find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (!hit) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const [key, value] of Object.entries(hit.headers)) headers.set(key, value);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    window.__laojiArm = next;
  }, rules);
}

async function fillCode(page: Page) {
  const code = page.getByRole('dialog').getByTestId('code');
  await code.click();
  await code.fill(OTP);
  await expect(code).toHaveValue(OTP);
}

/** 老用户。会话 access token 在内存里，登录后用站内链接进 /chat，不整页 goto。 */
async function loginOld(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  await dialog.getByTestId('send-code').click();
  await fillCode(page);
  await expect(dialog.getByTestId('submit')).toBeEnabled();
  await dialog.getByTestId('submit').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function openChat(page: Page) {
  await page.getByRole('link', { name: '对话' }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await expect(page.getByTestId('composer')).toBeEnabled();
  await expect(page.locator('[data-quota="qa_daily"]').first()).toContainText('今日剩余 50/50');
}

async function sendQuestion(page: Page, text: string) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(response.url()),
    { timeout: 20_000 },
  );
  await page.getByTestId('composer').fill(text);
  await page.getByRole('button', { name: '发送' }).click();
  return pending;
}

/** 只断言 ASCII 的事件名和 JSON 键。回复正文以页面气泡为准。 */
async function sseText(response: Awaited<ReturnType<typeof sendQuestion>>) {
  return new TextDecoder().decode(await response.body());
}

function qaEvents(req: Request) {
  const body = req.postDataJSON() as {
    events?: { name?: string; props?: Record<string, unknown> }[];
  } | null;
  return (body?.events ?? []).filter((event) => event.name === 'qa_feedback');
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
});

test('AC-08-1 /chat 发问后流式回复出现，点赞和点踩发出 qa_feedback', async ({ page }) => {
  await loginOld(page);
  await openChat(page);

  const streamed = await sendQuestion(page, QUESTION);
  expect(streamed.ok()).toBe(true);
  expect(streamed.headers()['content-type'] ?? '').toContain('text/event-stream');
  const raw = await sseText(streamed);
  expect(raw).toContain('event: delta');
  expect(raw).toContain('event: done');
  const bubble = page.locator('article[data-role="assistant"]');
  await expect(bubble).toHaveCount(1);
  await expect(bubble).toContainText(STREAM_REPLY);
  const answerId = await bubble.getAttribute('data-id');
  expect(answerId).toBeTruthy();

  const up = page.waitForRequest(
    (req) =>
      req.method() === 'POST' &&
      req.url().includes('/api/v1/events') &&
      (req.postData() ?? '').includes('"name":"qa_feedback"') &&
      (req.postData() ?? '').includes('"value":"up"'),
    { timeout: 12_000 },
  );
  await page.getByRole('button', { name: '赞' }).click();
  const upReq = await up;
  const upEvents = qaEvents(upReq);
  expect(upEvents).toHaveLength(1);
  expect(upEvents[0]?.props).toEqual({ value: 'up', answer_id: answerId, job_card_id: null });
  expect(Object.keys(upEvents[0]?.props ?? {})).toEqual(['value', 'answer_id', 'job_card_id']);
  await expect(page.getByRole('button', { name: '赞' })).toHaveAttribute('aria-pressed', 'true');

  const down = page.waitForRequest(
    (req) =>
      req.method() === 'POST' &&
      req.url().includes('/api/v1/events') &&
      (req.postData() ?? '').includes('"value":"down"'),
    { timeout: 12_000 },
  );
  await page.getByRole('button', { name: '踩' }).click();
  const downReq = await down;
  const downEvents = qaEvents(downReq);
  expect(downEvents).toHaveLength(1);
  expect(downEvents[0]?.props).toEqual({
    value: 'down',
    answer_id: answerId,
    job_card_id: null,
  });
  expect(Object.keys(downEvents[0]?.props ?? {})).toEqual(['value', 'answer_id', 'job_card_id']);
  await expect(page.getByRole('button', { name: '踩' })).toHaveAttribute('aria-pressed', 'true');
});

test('AC-08-5 /quota 首次达到 80% 时提示一次 quota.warn80', async ({ page }) => {
  await loginOld(page);
  await openChat(page);
  // fe-b-chat 用 x-chat-used 设定已结算次数。39 再成功一次跨过 floor(50*0.8)=40。
  // 不带头 x-mock-scenario：那个头会让本 mock 把 POST messages 让给 FE-A，qaUsed 不动。
  await arm(page, [{ urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-used': '39' } }]);

  const streamed = await sendQuestion(page, '第四十次');
  expect(streamed.ok()).toBe(true);
  const raw = await sseText(streamed);
  expect(raw).toContain('"warn80":true');
  expect(raw).toContain('"quota_remaining":10');
  const toast = page.locator('[data-copy-key="quota.warn80"]');
  await expect(toast).toHaveCount(1);
  await expect(toast).toHaveText(WARN80);
  await expect(page.locator('[data-quota="qa_daily"]').first()).toContainText('今日剩余 10/50');

  await arm(page, []);
  await sendQuestion(page, '第四十一次');
  await expect(page.locator('article[data-role="assistant"]')).toHaveCount(2);
  await expect(page.locator('[data-copy-key="quota.warn80"]')).toHaveCount(1);
  await expect(page.getByText('还剩 9 次')).toHaveCount(0);
});

test.fail(
  '配额 429（x-mock-scenario=quota_exhausted）显示 quota.exhausted 且发送按钮禁用',
  async ({ page }) => {
    // DEFECT: fe-b-chat 见到 x-mock-scenario 就把 POST /messages 让给后面的 handler。
    // FE-A 的 quota_exhausted 只拦岗位卡生成。聊天这条仍是 200 text/event-stream（done.warn80），
    // 不是 429 QUOTA_EXCEEDED。额度停在 50/50，不出现附录 F quota.exhausted，发送按钮和输入框保持可用。
    // 不改业务 src。
    await loginOld(page);
    await openChat(page);
    await arm(page, [
      {
        urlIncludes: '/messages',
        method: 'POST',
        headers: { 'x-mock-scenario': 'quota_exhausted' },
      },
    ]);

    const denied = await sendQuestion(page, '配额已经用完');
    expect(denied.status()).toBe(429);
    const payload = (await denied.json()) as { code?: string };
    expect(payload.code).toBe('QUOTA_EXCEEDED');
    await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0);
    await expect(page.locator('[data-copy-key="quota.exhausted"]').first()).toHaveText(EXHAUSTED);
    await expect(page.getByRole('button', { name: '发送' })).toBeDisabled();
    await expect(page.getByTestId('composer')).toBeDisabled();
  },
);
