/**
 * T50-03：开关与配置热更。浏览器 MSW，不改 web/src。
 * Playwright request 绕过 MSW，直调用 page.evaluate(fetch)。
 * 热更场景在本文件用 page.route 注入。登录用 e2e/helpers/login.ts。
 * 1b/1d 与押题开关的浏览器默认是关。不新增可见文案。
 * 额度卡读 GET /quota。MSW 在 service worker 里直接应答时 page.route 看不到，
 * 热更前给这两个 GET 加上 accept: msw/passthrough，再由 route 注入。
 */
import { expect, test, type Page, type Response, type Route } from '@playwright/test';
import { loginOnboarded } from './helpers/login';
import { openSettings } from './helpers/shell';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');
/** 岗位卡弹层在 720 高时页脚会落到视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

type QuotaItem = {
  key?: string;
  used?: number;
  reserved?: number;
  limit?: number;
  remaining?: number;
  warn80?: boolean;
};

type QuotaBody = {
  date?: string;
  reset_at?: string;
  items?: QuotaItem[];
};

/** 公开配置白名单字段，再加上本场景注入的 qa_daily。 */
const PUBLIC_QA5 = {
  wechat_login_enabled: false,
  resume_upload_enabled: true,
  terms_version: 'v1',
  feature_questions_enabled: false,
  job_cards_max: 50,
  resume_files_max: 20,
  qa_daily: 5,
};

function pathOf(url: string) {
  return new URL(url).pathname;
}

function withQaLimit(body: QuotaBody, limit: number): QuotaBody {
  return {
    ...body,
    items: (body.items ?? []).map((item) => {
      if (item.key !== 'qa_daily') return item;
      const used = item.used ?? 0;
      const reserved = item.reserved ?? 0;
      return { ...item, limit, remaining: Math.max(0, limit - used - reserved) };
    }),
  };
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
}

async function saveCard(page: Page) {
  await page.getByTestId('empty-new').click();
  await page.getByRole('textbox', { name: '岗位名' }).fill('数据开发');
  await page.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await page.getByRole('textbox', { name: 'JD' }).fill(JD);
  await page.getByRole('textbox', { name: '自述' }).fill('做过离线数仓和指标口径治理');
  await page.getByRole('button', { name: '保存并解析' }).click();
  await expect(page.getByTestId('card-dialog')).toBeHidden();
  await expect(page.getByTestId('generate')).toBeEnabled();
}

const HOT_QA = 'e2e-hot-qa';

/**
 * 标记打开后，只让额度与公开配置绕过 MSW。
 * msw 看到 accept 含 msw/passthrough 就不再用 handler，service worker 再发一次网络请求。
 */
async function armMswPassthrough(page: Page) {
  await page.addInitScript(() => {
    const flag = 'e2e-hot-qa';
    const native = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        if (sessionStorage.getItem(flag) !== '5') return native(input, init);
        const raw =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const path = new URL(raw, location.origin).pathname;
        if (path !== '/api/v1/quota' && path !== '/api/v1/config/public')
          return native(input, init);
        const method = String(
          init?.method ?? (input instanceof Request ? input.method : 'GET'),
        ).toUpperCase();
        if (method !== 'GET') return native(input, init);
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!headers.get('accept')?.includes('msw/passthrough')) {
          headers.append('accept', 'msw/passthrough');
        }
        return native(input, { ...init, headers });
      } catch {
        return native(input, init);
      }
    };
  });
}

/** 同一份 GET JSON 挂在 page.route，也挂在 context.route。后者才能接到 service worker 的网络请求。 */
async function routeGetJson(
  page: Page,
  pathname: string,
  body: () => unknown,
  hits: { n: number },
) {
  const match = (url: URL) => url.pathname === pathname;
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    hits.n += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body()),
    });
  };
  await page.route(match, handler);
  await page.context().route(match, handler);
}

/** 关闭段若单独发请求，这条 route 会拦住并记下来。 */
async function armClosedSectionRoutes(page: Page) {
  const hits: string[] = [];
  const blocked = (url: URL) =>
    url.pathname.startsWith('/api/v1/') && /truth|strategy|feature_p1_1[bd]/.test(url.pathname);
  await page.route(blocked, async (route) => {
    hits.push(`${route.request().method()} ${pathOf(route.request().url())}`);
    await route.abort();
  });
  return hits;
}

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现。 */
async function waitForMatchChecklist(page: Page, timeout: number) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
}

test('AC-09-42 1b/1d 开关关时真相局和面试策略不显示且不发请求', async ({ page }) => {
  test.setTimeout(90_000);
  const hits = await armClosedSectionRoutes(page);
  await loginOnboarded(page);
  await openPrep(page);
  await saveCard(page);
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('breakdown')).toContainText('离线数仓', { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: '岗位真相局' })).toHaveCount(0);
  await expect(page.getByTestId('truth')).toHaveCount(0);
  await expect(page.getByTestId('breakdown')).not.toContainText('有离线数仓经验');
  await expect(page.getByTestId('breakdown')).not.toContainText('即将开放');
  await waitForMatchChecklist(page, 30_000);
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByTestId('match-panel')).toBeVisible();
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '面试策略' })).toHaveCount(0);
  await expect(page.getByTestId('strategy')).toHaveCount(0);
  await expect(page.getByText('用项目讲指标')).toHaveCount(0);
  expect(hits).toEqual([]);

  const card = await page.evaluate(async () => {
    const id = sessionStorage.getItem('laoji.prep.card');
    const res = await fetch(`/api/v1/job-cards/${id}`);
    const body = (await res.json()) as {
      breakdown?: { truth?: unknown };
      plan?: { strategy?: unknown };
    };
    return {
      status: res.status,
      truth: body.breakdown?.truth ?? null,
      strategy: body.plan?.strategy ?? null,
    };
  });
  expect(card.status).toBe(200);
  expect(card.truth).toBeNull();
  expect(card.strategy).toBeNull();
});

test('AC-09-44 押题开关关时押题入口不显示且点击不发请求', async ({ page }) => {
  await loginOnboarded(page);
  await openPrep(page);
  const step = page.getByTestId('step-2');
  await expect(step).toBeVisible();
  await expect(step).toHaveAttribute('aria-disabled', 'true');
  await expect(step).toHaveAttribute('data-coming-soon', 'true');
  await expect(page.getByRole('link', { name: '面试押题' })).toHaveCount(0);
  await expect(page.locator('a[href="/prep/questions"]')).toHaveCount(0);

  const posted = page
    .waitForRequest((req) => req.method() === 'POST' && pathOf(req.url()).includes('/questions'), {
      timeout: 1_500,
    })
    .then(
      () => true,
      () => false,
    );
  await step.click();
  expect(await posted).toBe(false);
  await expect(page).not.toHaveURL(/\/prep\/questions/);
});

/**
 * 押题开关默认关闭。直调 POST /job-cards/{id}/questions 走浏览器 MSW，
 * 返回 403 FEATURE_DISABLED，与 respond.ts 的 ERROR_STATUS 一致。
 */
test('AC-09-44 押题开关关时直调返回 403', async ({ page }) => {
  await loginOnboarded(page);
  const direct = await page.evaluate(async () => {
    const res = await fetch('/api/v1/job-cards/00000000-0000-4000-8000-000000000099/questions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    let code: string | null = null;
    try {
      const body = (await res.json()) as { code?: string };
      code = typeof body.code === 'string' ? body.code : null;
    } catch {
      code = null;
    }
    return { status: res.status, code };
  });
  expect(direct).toEqual({ status: 403, code: 'FEATURE_DISABLED' });
});

test('AC-16-1 public config 返回 qa_daily=5，刷新后额度卡上限显示 5', async ({ page }) => {
  let quotaSnap: QuotaBody | null = null;
  const onQuota = async (res: Response) => {
    if (res.request().method() !== 'GET' || pathOf(res.url()) !== '/api/v1/quota') return;
    try {
      quotaSnap = (await res.json()) as QuotaBody;
    } catch {
      /* 非 JSON 的额度响应不作为热更底稿 */
    }
  };
  page.on('response', onQuota);

  await loginOnboarded(page);
  await openSettings(page);
  const card = page.getByRole('region', { name: '今日剩余额度' });
  const qa = card.locator('[data-quota-row="qa_daily"]');
  await expect(qa).toHaveAttribute('data-limit', '50');
  await expect(qa).toContainText('50 / 50 剩余');
  await expect.poll(() => quotaSnap?.items?.some((item) => item.key === 'qa_daily')).toBe(true);
  page.off('response', onQuota);
  const base = quotaSnap;
  if (!base) throw new Error('missing quota snapshot');

  await page.evaluate((key) => sessionStorage.setItem(key, '5'), HOT_QA);
  await armMswPassthrough(page);
  const configHits = { n: 0 };
  const quotaHits = { n: 0 };
  await routeGetJson(page, '/api/v1/config/public', () => PUBLIC_QA5, configHits);
  await routeGetJson(page, '/api/v1/quota', () => withQaLimit(base, 5), quotaHits);

  await page.reload();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  const again = page.getByRole('region', { name: '今日剩余额度' });
  const qaAgain = again.locator('[data-quota-row="qa_daily"]');
  await expect(qaAgain).toHaveAttribute('data-limit', '5');
  await expect(qaAgain).toContainText('5 / 5 剩余');
  await expect(again.locator('[data-quota-row="organize_daily"]')).toHaveAttribute(
    'data-limit',
    '30',
  );
  await expect(again.locator('[data-quota-row="jobprep_daily"]')).toHaveAttribute(
    'data-limit',
    '10',
  );
  await expect(again.locator('[data-quota-row="questions_daily"]')).toHaveAttribute(
    'data-limit',
    '5',
  );
  await expect(again.locator('[data-quota-row="ppt_daily"]')).toHaveAttribute('data-limit', '3');

  const read = await page.evaluate(async () => {
    const configRes = await fetch('/api/v1/config/public');
    const quotaRes = await fetch('/api/v1/quota');
    const config = (await configRes.json()) as { qa_daily?: number };
    const quota = (await quotaRes.json()) as {
      items?: { key?: string; limit?: number }[];
    };
    const item = quota.items?.find((row) => row.key === 'qa_daily');
    return {
      configStatus: configRes.status,
      qaDaily: config.qa_daily ?? null,
      quotaStatus: quotaRes.status,
      limit: item?.limit ?? null,
    };
  });
  expect(read).toEqual({ configStatus: 200, qaDaily: 5, quotaStatus: 200, limit: 5 });
  expect(configHits.n).toBeGreaterThan(0);
  expect(quotaHits.n).toBeGreaterThan(0);
});
