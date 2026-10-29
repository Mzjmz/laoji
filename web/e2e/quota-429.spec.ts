/**
 * T50-01：配额 429 与重试上限。
 * 登录和岗位卡仍走浏览器 MSW。要改写的请求带上 msw/passthrough，服务工作线程放行后由 context.route 注入。
 * page.route 看不到服务工作线程自己发出的请求。页面里直接调接口用 page.evaluate(fetch)。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { t } from '@/lib/i18n';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESET_AT = '2026-10-29T16:00:00.000Z';
const QUESTIONS_EXHAUSTED = t('quota.exhausted', { 功能: '押题' });
const PREP_EXHAUSTED = t('quota.exhausted', { 功能: '岗位解析' });
const RETRY_USER = t('prep.retry_limit_user');
const MODEL_POST =
  /\/(?:llm|chat\/completions|embeddings|models|breakdown|match|questions)(?:\?|$)/;

type ArmRule = { urlIncludes: string; method: string };
type Seen = { url: string; method: string };
type CardSnap = { phase?: string | null; analyze_status?: string | null };

declare global {
  interface Window {
    __laojiRoute?: ArmRule[];
    __laojiScenario?: string | null;
    __laojiSeen?: Seen[];
    __laojiMark?: number;
  }
}

function quotaBody() {
  return {
    date: '2026-10-29',
    reset_at: RESET_AT,
    items: [
      { key: 'jobprep_daily', used: 0, reserved: 0, limit: 10, remaining: 10, warn80: false },
      { key: 'questions_daily', used: 5, reserved: 0, limit: 5, remaining: 0, warn80: false },
      { key: 'qa_daily', used: 0, reserved: 0, limit: 50, remaining: 50, warn80: false },
      { key: 'organize_daily', used: 0, reserved: 0, limit: 30, remaining: 30, warn80: false },
      { key: 'ppt_daily', used: 0, reserved: 0, limit: 3, remaining: 3, warn80: false },
      { key: 'export_daily', used: 0, reserved: 0, limit: 5, remaining: 5, warn80: false },
    ],
  };
}

const QUOTA_EXCEEDED = {
  code: 'QUOTA_EXCEEDED',
  message: 'QUOTA_EXCEEDED',
  details: {
    key: 'jobprep_daily',
    kind: 'jobprep_daily',
    limit: 10,
    remaining: 0,
    reset_at: RESET_AT,
  },
  request_id: 'e2e-quota',
};

const RETRY_LIMIT_USER = {
  code: 'RETRY_LIMIT',
  message: 'RETRY_LIMIT',
  details: { scope: 'user' },
  request_id: 'e2e-retry',
};

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'x-e2e-injected': '1' },
    body: JSON.stringify(body),
  });
}

/** MSW 放行后的请求从服务工作线程发出，只有浏览器上下文上的 route 能改写它。 */
async function routePassthrough(page: Page, url: RegExp, handler: (route: Route) => Promise<void>) {
  await page.context().route(url, handler);
}

async function install(page: Page) {
  await page.addInitScript(() => {
    window.__laojiRoute = [];
    window.__laojiScenario = null;
    window.__laojiSeen = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      window.__laojiSeen?.push({ url, method });
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-mock-feature', 'questions');
      if (window.__laojiScenario) headers.set('x-mock-scenario', window.__laojiScenario);
      const armed = (window.__laojiRoute ?? []).some(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      // Accept 带 msw/passthrough 时，MSW 不模拟这次请求，改由下面的 context.route 注入。
      if (armed) headers.append('accept', 'msw/passthrough');
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    window.__laojiRoute = next;
  }, rules);
}

async function setScenario(page: Page, scenario: string | null) {
  await page.evaluate((next) => {
    window.__laojiScenario = next;
  }, scenario);
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await expect(page.getByTestId('empty-new')).toBeVisible();
}

async function saveCard(page: Page) {
  await page.getByTestId('empty-new').click();
  await page.getByRole('textbox', { name: '岗位名' }).fill('数据开发');
  await page.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await page.getByRole('textbox', { name: 'JD' }).fill(JD);
  await page.getByRole('button', { name: '保存并解析' }).click();
  await expect(page.getByTestId('card-dialog')).toBeHidden();
  await expect(page.getByTestId('generate')).toBeEnabled();
}

async function readCard(page: Page): Promise<CardSnap> {
  return page.evaluate(async () => {
    const id = sessionStorage.getItem('laoji.prep.card');
    if (!id) throw new Error('missing card');
    const res = await fetch(`/api/v1/job-cards/${id}`);
    if (!res.ok) throw new Error(String(res.status));
    return res.json() as Promise<CardSnap>;
  });
}

test.beforeEach(async ({ page }) => {
  await install(page);
});

test('AC-09-10b questions_daily 已用 5 次再点生成显示 S36 quota.exhausted 且不发出生成请求', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  await openPrep(page);
  await saveCard(page);
  await expect(page.getByTestId('step-2')).toHaveAttribute('href', '/prep/questions');
  await page.getByTestId('step-2').click();
  await expect(page).toHaveURL(/\/prep\/questions$/);
  await expect(page.getByTestId('questions-panel')).toBeVisible();
  await page.getByTestId('questions-generate').click();
  await expect(page.getByTestId('questions-generate')).toHaveText('重新生成');

  await routePassthrough(page, /\/api\/v1\/quota(?:\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await fulfillJson(route, 200, quotaBody());
  });
  await arm(page, [{ urlIncludes: '/api/v1/quota', method: 'GET' }]);
  await page.getByTestId('step-1').click();
  await expect(page).toHaveURL(/\/prep$/);
  const quota = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && /\/api\/v1\/quota(?:\?|$)/.test(response.url()),
  );
  await page.getByTestId('generate').click();
  const quotaRes = await quota;
  expect(quotaRes.headers()['x-e2e-injected']).toBe('1');
  const payload = (await quotaRes.json()) as {
    items?: { key?: string; used?: number; remaining?: number }[];
  };
  const questions = payload.items?.find((item) => item.key === 'questions_daily');
  expect(questions).toMatchObject({ used: 5, remaining: 0 });

  await page.getByTestId('step-2').click();
  await expect(page).toHaveURL(/\/prep\/questions$/);
  const button = page.getByTestId('questions-generate');
  await expect(button).toHaveText('重新生成');
  await expect(button).toHaveAttribute('data-cell', 'S36');
  await expect(button).toBeDisabled();
  await expect(
    page.getByTestId('questions-panel').locator('[data-copy-key="quota.exhausted"]'),
  ).toHaveText(QUESTIONS_EXHAUSTED);

  const before = await page.evaluate(() => window.__laojiSeen?.length ?? 0);
  await button.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  // 禁用按钮不会自己发请求。留出一点时间，确认点击后仍然没有 POST /questions。
  await page.waitForTimeout(500);
  const posts = await page.evaluate((from) => {
    return (window.__laojiSeen ?? [])
      .slice(from)
      .filter((row) => row.method === 'POST' && /\/questions(?:\?|$)/.test(row.url)).length;
  }, before);
  expect(posts).toBe(0);
});

test('AC-16-8 配额路由 429 QUOTA_EXCEEDED 带 details.reset_at 时前端选 S36', async ({ page }) => {
  await loginOnboarded(page);
  await openPrep(page);
  await saveCard(page);
  await routePassthrough(page, /\/api\/v1\/job-cards\/[^/]+\/breakdown$/, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await fulfillJson(route, 429, QUOTA_EXCEEDED);
  });
  await arm(page, [{ urlIncludes: '/breakdown', method: 'POST' }]);

  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/job-cards\/[^/]+\/breakdown$/.test(response.url()),
  );
  await page.getByTestId('generate').click();
  const denied = await pending;
  expect(denied.status()).toBe(429);
  expect(denied.headers()['x-e2e-injected']).toBe('1');
  const body = (await denied.json()) as {
    code?: string;
    details?: { reset_at?: string; key?: string };
  };
  expect(body.code).toBe('QUOTA_EXCEEDED');
  expect(body.details?.key).toBe('jobprep_daily');
  expect(body.details?.reset_at).toBe(RESET_AT);

  const inline = page.getByTestId('inline-error');
  await expect(inline).toHaveAttribute('data-copy-key', 'quota.exhausted');
  await expect(inline).toHaveText(PREP_EXHAUSTED);
  await expect(page.locator('[data-copy-key="ppt.link_limit"]')).toHaveCount(0);
  await expect(page.locator('[data-copy-key="quota.exhausted"]').first()).toBeVisible();

  const card = await readCard(page);
  expect(card.analyze_status).toBe('none');
  expect(card.phase).not.toBe('running');
  await expect(page.getByTestId('generate')).toBeEnabled();
});

test('AC-09-43 当日用户第 11 次重试返回 429 scope=user 且不调用模型', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOnboarded(page);
  await openPrep(page);
  await saveCard(page);
  await setScenario(page, 'step2_fail');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('retry-step')).toBeEnabled({ timeout: 30_000 });
  await setScenario(page, null);
  const card = await readCard(page);
  expect(card.phase).toBe('awaiting_retry');

  let retries = 0;
  await routePassthrough(page, /\/api\/v1\/job-cards\/[^/]+\/retry$/, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    retries += 1;
    if (retries <= 10) {
      await fulfillJson(route, 202, card);
      return;
    }
    await fulfillJson(route, 429, RETRY_LIMIT_USER);
  });
  await arm(page, [{ urlIncludes: '/retry', method: 'POST' }]);

  for (let n = 1; n <= 10; n += 1) {
    const pending = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && /\/retry(?:\?|$)/.test(response.url()),
    );
    await page.getByTestId('retry-step').click();
    const ok = await pending;
    expect(ok.status(), `第 ${n} 次重试`).toBe(202);
    expect(ok.headers()['x-e2e-injected']).toBe('1');
    await expect(page.getByTestId('retry-step')).toBeEnabled();
  }

  await page.evaluate(() => {
    window.__laojiMark = window.__laojiSeen?.length ?? 0;
  });
  const pending = page.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/retry(?:\?|$)/.test(response.url()),
  );
  await page.getByTestId('retry-step').click();
  const denied = await pending;
  expect(denied.status()).toBe(429);
  expect(denied.headers()['x-e2e-injected']).toBe('1');
  const body = (await denied.json()) as { code?: string; details?: { scope?: string } };
  expect(body.code).toBe('RETRY_LIMIT');
  expect(body.details?.scope).toBe('user');
  const inline = page.getByTestId('inline-error');
  await expect(inline).toHaveAttribute('data-copy-key', 'prep.retry_limit_user');
  await expect(inline).toHaveText(RETRY_USER);
  await expect(page.locator('[data-copy-key="prep.retry_limit"]')).toHaveCount(0);
  await expect(page.getByTestId('retry-step')).toBeEnabled();
  await expect(page.locator('[data-copy-key="prep.generating"]')).toHaveCount(0);

  await page.waitForTimeout(400);
  const after = await page.evaluate(() =>
    (window.__laojiSeen ?? []).slice(window.__laojiMark ?? 0),
  );
  expect(
    after.filter((row) => row.method === 'POST' && /\/retry(?:\?|$)/.test(row.url)),
  ).toHaveLength(1);
  expect(after.filter((row) => row.method === 'POST' && MODEL_POST.test(row.url))).toEqual([]);
  const again = await readCard(page);
  expect(again.phase).toBe('awaiting_retry');
  expect(again.analyze_status).not.toBe('generating');
});
