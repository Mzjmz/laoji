/**
 * T49-02：失败步重试与状态码。只在 Chromium 上跑。
 * 本批不改 fe-a-prep.ts。MSW 的 service worker 会在页面里把请求消化掉，
 * page.route 看不到。这里关掉 worker，并挡住 fallback 对 fetch 的替换，
 * 让岗位解析的场景由本文件的 page.route 注入。
 * 登录后的跳转走客户端路由。不新增可见文案，不改基线 PNG。
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

test.use({ viewport: { width: 1280, height: 2000 }, serviceWorkers: 'block' });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const SUMMARY = '这个岗位要做离线数仓、任务开发和指标口径。';
const ORDER = ['breakdown', 'match', 'plan'] as const;
type Step = (typeof ORDER)[number];
type StepState = 'pending' | 'running' | 'ok' | 'failed' | 'skipped';
type FailAt = 'match' | 'plan' | null;

type Card = {
  id: string;
  title: string;
  company: string;
  jd_text: string;
  phase: 'done' | 'running' | 'awaiting_retry' | 'failed';
  analyze_status: 'none' | 'generating' | 'partial' | 'failed' | 'ready';
  step_status: Record<Step, StepState>;
  progress: number;
  breakdown: { summary: string } | null;
  notice: 'retry_expired' | 'retry_limit_card' | null;
  retryCount: number;
  reserved: boolean;
  settled: boolean;
  failAt: FailAt;
  updated_at: string;
};

type World = {
  failAt: FailAt;
  /** 下一次「重试此步」按受理日已过北京时间 24 点处理。 */
  expired: boolean;
  /** 第一发 breakdown 在回 202 前停住，方便同卡再发。 */
  holdBreakdown: boolean;
  releaseHold: (() => void) | null;
  seq: number;
  quota: { used: number; reserved: number; limit: number };
  cards: Map<string, Card>;
};

function createWorld(): World {
  return {
    failAt: null,
    expired: false,
    holdBreakdown: false,
    releaseHold: null,
    seq: 0,
    quota: { used: 0, reserved: 0, limit: 10 },
    cards: new Map(),
  };
}

function stamp() {
  return new Date().toISOString();
}

function blankCard(id: string, title: string, company: string, jd: string): Card {
  return {
    id,
    title,
    company,
    jd_text: jd,
    phase: 'done',
    analyze_status: 'none',
    step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    progress: 0,
    breakdown: null,
    notice: null,
    retryCount: 0,
    reserved: false,
    settled: false,
    failAt: null,
    updated_at: stamp(),
  };
}

function publish(card: Card) {
  const ready =
    card.analyze_status === 'ready' && ORDER.every((key) => card.step_status[key] === 'ok');
  card.progress = ready ? 100 : 0;
  card.updated_at = stamp();
  return {
    id: card.id,
    title: card.title,
    company: card.company,
    jd_text: card.jd_text,
    has_resume: false,
    analyze_status: card.analyze_status,
    step_status: { ...card.step_status },
    questions_status: 'none',
    progress: card.progress,
    phase: card.phase,
    updated_at: card.updated_at,
    created_at: card.updated_at,
    breakdown: card.breakdown ? { summary: SUMMARY } : null,
    notice: card.notice,
  };
}

function summary(card: Card) {
  const published: Record<string, unknown> = { ...publish(card) };
  delete published.jd_text;
  return published;
}

function reserve(card: Card, world: World) {
  if (card.reserved || card.settled) return;
  card.reserved = true;
  world.quota.reserved += 1;
}

function release(card: Card, world: World) {
  if (!card.reserved) return;
  card.reserved = false;
  world.quota.reserved = Math.max(0, world.quota.reserved - 1);
}

function settle(card: Card, world: World) {
  if (!card.reserved || card.settled) return;
  card.reserved = false;
  card.settled = true;
  world.quota.reserved = Math.max(0, world.quota.reserved - 1);
  world.quota.used += 1;
}

function beginRun(card: Card, from: number, failAt: FailAt) {
  card.analyze_status = 'generating';
  card.phase = 'running';
  card.failAt = failAt;
  card.notice = null;
  card.progress = 0;
  ORDER.forEach((key, index) => {
    if (index >= from) card.step_status[key] = 'pending';
  });
}

function advance(card: Card, world: World) {
  if (card.analyze_status !== 'generating') return;
  const index = ORDER.findIndex(
    (key) => card.step_status[key] === 'running' || card.step_status[key] === 'pending',
  );
  if (index < 0) return;
  const key = ORDER[index]!;
  if (card.step_status[key] === 'pending') {
    card.step_status[key] = 'running';
    card.phase = 'running';
    return;
  }
  if (card.failAt === key) {
    card.step_status[key] = 'failed';
    card.failAt = null;
    if (key === 'match') card.step_status.plan = 'skipped';
    card.analyze_status = 'partial';
    card.phase = 'awaiting_retry';
    card.progress = 0;
    return;
  }
  card.step_status[key] = 'ok';
  if (key === 'breakdown') card.breakdown = { summary: SUMMARY };
  if (key === 'match') settle(card, world);
  if (key === 'plan') {
    card.analyze_status = 'ready';
    card.phase = 'done';
  }
}

type Reply = { status: number; contentType: string; body: string };

function json(status: number, body: unknown): Reply {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

function err(status: number, code: string, details: Record<string, unknown> = {}): Reply {
  return json(status, { code, message: code, details, request_id: 'e2e-prep-retry' });
}

function quotaBody(world: World) {
  const { used, reserved, limit } = world.quota;
  const remaining = Math.max(0, limit - used - reserved);
  const row = (key: string, itemLimit: number, itemUsed = 0, itemReserved = 0) => ({
    key,
    used: itemUsed,
    reserved: itemReserved,
    limit: itemLimit,
    warn80: false,
    remaining: Math.max(0, itemLimit - itemUsed - itemReserved),
  });
  return {
    date: '2026-10-29',
    reset_at: '2026-10-29T16:00:00.000Z',
    jobprep_remaining: remaining,
    items: [
      row('qa_daily', 50),
      row('organize_daily', 30),
      row('jobprep_daily', limit, used, reserved),
      row('questions_daily', 5),
      row('ppt_daily', 3),
      row('export_daily', 1),
    ],
  };
}

function startBreakdown(card: Card, world: World): Reply {
  if (card.phase === 'running') return err(409, 'TASK_IN_PROGRESS', { phase: 'running' });
  if (!card.settled) reserve(card, world);
  beginRun(card, 0, world.failAt);
  return json(202, publish(card));
}

function startRetry(card: Card, world: World): Reply {
  if (world.expired) {
    release(card, world);
    card.phase = 'failed';
    card.notice = 'retry_expired';
    return err(409, 'RETRY_EXPIRED');
  }
  if (card.retryCount >= 3) {
    card.notice = 'retry_limit_card';
    return err(429, 'RETRY_LIMIT', { scope: 'card' });
  }
  if (card.phase !== 'awaiting_retry') return err(409, 'STATE_CONFLICT');
  card.retryCount += 1;
  const from = card.step_status.match === 'failed' ? 1 : 2;
  beginRun(card, from, world.failAt);
  return json(202, publish(card));
}

async function dispatch(world: World, method: string, path: string, route: Route): Promise<Reply> {
  if (method === 'GET' && path === '/api/v1/config/public') {
    return json(200, {
      wechat_login_enabled: false,
      terms_version: 'v1',
      resume_upload_enabled: true,
      feature_questions_enabled: false,
      job_cards_max: 50,
      resume_files_max: 20,
    });
  }
  if (method === 'POST' && path === '/api/v1/auth/otp')
    return { status: 204, contentType: 'text/plain', body: '' };
  if (method === 'POST' && path === '/api/v1/auth/verify') {
    return json(200, {
      session: { access_token: 'e2e-access', refresh_token: 'e2e-refresh', expires_at: 1893456000 },
      is_new_user: false,
      onboarded: true,
    });
  }
  if (method === 'POST' && path === '/api/v1/auth/refresh') {
    return json(200, {
      access_token: 'e2e-access',
      refresh_token: 'e2e-refresh',
      expires_at: 1893456000,
    });
  }
  if (method === 'GET' && path === '/api/v1/me') {
    return json(200, {
      id: '00000000-0000-4000-8000-0000000000aa',
      email: 'old@example.com',
      nickname: '老己',
      avatar_file_id: null,
      avatar_url: null,
      target_roles: ['dw'],
      onboarded: true,
      created_at: '2026-10-29T00:00:00.000Z',
    });
  }
  if (method === 'GET' && path === '/api/v1/spaces') {
    return json(200, [
      {
        id: '00000000-0000-4000-8000-000000000001',
        name: '数据开发',
        type: 'custom',
        is_system: false,
        entry_count: 0,
        updated_at: '2026-10-29T00:00:00.000Z',
      },
    ]);
  }
  if (method === 'GET' && /\/spaces\/[^/]+\/categories$/.test(path)) return json(200, []);
  if (method === 'GET' && path === '/api/v1/entries')
    return json(200, { items: [], next_cursor: null });
  if (method === 'POST' && path === '/api/v1/events') return json(202, { accepted: 1 });
  if (method === 'GET' && path === '/api/v1/quota') return json(200, quotaBody(world));
  if (method === 'GET' && path === '/api/v1/job-cards') {
    const items = [...world.cards.values()]
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(summary);
    return json(200, { items, next_cursor: null });
  }
  if (method === 'POST' && path === '/api/v1/job-cards') {
    const body = route.request().postDataJSON() as {
      title?: string;
      company?: string;
      jd_text?: string;
    };
    world.seq += 1;
    const id = `00000000-0000-4000-8000-${String(world.seq).padStart(12, '0')}`;
    const card = blankCard(id, body.title ?? '岗位', body.company ?? '', body.jd_text ?? JD);
    world.cards.set(id, card);
    return json(201, publish(card));
  }
  const one = path.match(/^\/api\/v1\/job-cards\/([^/]+)$/);
  if (one && method === 'GET') {
    const card = world.cards.get(one[1] ?? '');
    if (!card) return err(404, 'NOT_FOUND');
    advance(card, world);
    return json(200, publish(card));
  }
  const breakdown = path.match(/^\/api\/v1\/job-cards\/([^/]+)\/breakdown$/);
  if (breakdown && method === 'POST') {
    const card = world.cards.get(breakdown[1] ?? '');
    if (!card) return err(404, 'NOT_FOUND');
    if (world.holdBreakdown) {
      world.holdBreakdown = false;
      const reply = startBreakdown(card, world);
      await new Promise<void>((resolve) => {
        world.releaseHold = resolve;
      });
      return reply;
    }
    return startBreakdown(card, world);
  }
  const retry = path.match(/^\/api\/v1\/job-cards\/([^/]+)\/retry$/);
  if (retry && method === 'POST') {
    const card = world.cards.get(retry[1] ?? '');
    if (!card) return err(404, 'NOT_FOUND');
    return startRetry(card, world);
  }
  return json(200, {});
}

async function handle(route: Route, world: World) {
  const url = new URL(route.request().url());
  const reply = await dispatch(world, route.request().method(), url.pathname, route);
  if (reply.status === 204) {
    await route.fulfill({ status: 204, body: '' });
    return;
  }
  await route.fulfill(reply);
}

async function installBypass(page: Page) {
  await page.addInitScript(() => {
    const proto = Navigator.prototype as unknown as { serviceWorker?: ServiceWorkerContainer };
    delete proto.serviceWorker;
    const orig = globalThis.fetch.bind(globalThis);
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      enumerable: true,
      get: () => orig,
      set: () => undefined,
    });
  });
}

let world: World;

test.beforeEach(async ({ page }) => {
  world = createWorld();
  await page.clock.install({ time: new Date('2026-10-29T03:00:00Z') });
  await installBypass(page);
  await page.route('**/api/v1/**', (route) => handle(route, world));
  await loginOnboarded(page);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
});

async function createCard(page: Page) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill('数据开发');
  await dialog.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('面试准备 · 数据开发')).toBeVisible();
}

/** 时钟被冻结，轮询要靠拨时间。拨完看一眼目标是否出现。 */
async function pumpUntil(page: Page, ready: Locator) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await ready.isVisible().catch(() => false)) return;
    await page.clock.runFor(2_000);
  }
  await expect(ready).toBeVisible();
}

async function openSettings(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置' })
    .click();
  await expect(page.getByRole('region', { name: '今日剩余额度' })).toBeVisible();
}

function jobprep(page: Page) {
  return page.locator('[data-quota-row="jobprep_daily"]');
}

test('AC-09-17a 步骤 2 失败为 partial，拆解保留，重试此步成功', async ({ page }) => {
  world.failAt = 'match';
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const failed = page.locator('[data-cell="J10"][data-copy-key="prep.step_failed"]');
  await pumpUntil(page, failed);
  await expect(failed).toHaveText(COPY['prep.step_failed']);
  await expect(page.getByTestId('breakdown')).toContainText(SUMMARY);
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '0');
  await expect(page.getByText('备战清单', { exact: true })).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await expect(page.getByTestId('retry-step')).toBeEnabled();
  await expect(page.locator('[data-copy-key="prep.failed"]')).toHaveCount(0);
  await expect(page.locator('[data-quota="jobprep_daily"]')).toHaveText('岗位解析 今日剩余 9/10');

  await page.clock.fastForward(35_000);
  await openSettings(page);
  await expect(jobprep(page)).toHaveAttribute('data-used', '0');
  await expect(jobprep(page)).toHaveAttribute('data-reserved', '1');

  world.failAt = null;
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('retry-step')).toBeEnabled();
  await page.getByTestId('retry-step').click();
  await pumpUntil(page, page.getByText('已完成', { exact: true }));
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '100');
  await expect(page.getByTestId('breakdown')).toContainText(SUMMARY);
  await expect(page.locator('[data-copy-key="prep.step_failed"]')).toHaveCount(0);
  await expect(page.getByTestId('retry-step')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveAttribute('data-status', 'ok');

  await page.clock.fastForward(35_000);
  await openSettings(page);
  await expect(jobprep(page)).toHaveAttribute('data-used', '1');
  await expect(jobprep(page)).toHaveAttribute('data-reserved', '0');
  await expect(jobprep(page)).toHaveAttribute('data-remaining', '9');
});

test('AC-09-17b 步骤 3 失败后重试不再改已结算次数', async ({ page }) => {
  world.failAt = 'plan';
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const failed = page.locator('[data-cell="J10"][data-copy-key="prep.step_failed"]');
  await pumpUntil(page, failed);
  await expect(page.getByTestId('breakdown')).toContainText(SUMMARY);
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '0');
  await expect(page.locator('[data-quota="jobprep_daily"]')).toHaveText('岗位解析 今日剩余 9/10');

  world.failAt = null;
  const quota = page.waitForResponse(
    (response) => response.url().includes('/api/v1/quota') && response.request().method() === 'GET',
  );
  await page.getByTestId('retry-step').click();
  const settled = (await (await quota).json()) as {
    items: { key: string; used: number; reserved: number; remaining: number }[];
  };
  const job = settled.items.find((item) => item.key === 'jobprep_daily');
  expect(job).toMatchObject({ used: 1, reserved: 0, remaining: 9 });

  await pumpUntil(page, page.getByText('已完成', { exact: true }));
  await expect(page.getByTestId('breakdown')).toContainText(SUMMARY);
  await expect(page.locator('[data-quota="jobprep_daily"]')).toHaveText('岗位解析 今日剩余 9/10');
  await page.clock.fastForward(35_000);
  await openSettings(page);
  await expect(jobprep(page)).toHaveAttribute('data-used', '1');
  await expect(jobprep(page)).toHaveAttribute('data-reserved', '0');
  await expect(jobprep(page)).toContainText('已用 1');
  await expect(jobprep(page)).toContainText('预留 0');
});

test('AC-09-23 partial 时进度 0% 且 J10 无小己', async ({ page }) => {
  world.failAt = 'match';
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const j10 = page.locator('[data-cell="J10"][data-copy-key="prep.step_failed"]');
  await pumpUntil(page, j10);
  await expect(j10).toHaveText(COPY['prep.step_failed']);
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '0');
  await expect(page.getByTestId('progress')).toHaveText('0%');
  await expect(page.getByText('已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('prep-stage').locator('img')).toHaveCount(0);
  await expect(page.getByTestId('prep-stage').locator('[data-pose]')).toHaveCount(0);
  await expect(j10.locator('img')).toHaveCount(0);
});

test('AC-09-25 当卡第 4 次重试提示 RETRY_LIMIT', async ({ page }) => {
  test.setTimeout(90_000);
  world.failAt = 'match';
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const failed = page.locator('[data-copy-key="prep.step_failed"]');
  await pumpUntil(page, failed);
  for (let n = 0; n < 3; n += 1) {
    await page.getByTestId('retry-step').click();
    await expect(page.locator('[data-copy-key="prep.generating"]')).toBeVisible();
    await pumpUntil(page, failed);
    await expect(page.getByTestId('retry-step')).toBeEnabled();
  }
  const pending = page.waitForResponse(
    (response) => response.url().includes('/retry') && response.request().method() === 'POST',
  );
  await page.getByTestId('retry-step').click();
  const res = await pending;
  expect(res.status()).toBe(429);
  const body = (await res.json()) as { code?: string; details?: { scope?: string } };
  expect(body.code).toBe('RETRY_LIMIT');
  expect(body.details?.scope).toBe('card');
  const limit = page.locator('[data-copy-key="prep.retry_limit_card"]');
  await expect(limit.first()).toBeVisible();
  await expect(limit.first()).toHaveText(COPY['prep.retry_limit_card']);
  await expect(
    page.locator('[data-cell="J16a"][data-copy-key="prep.retry_limit_card"]'),
  ).toBeVisible();
  await expect(page.locator('[data-quota="jobprep_daily"]')).toHaveText('岗位解析 今日剩余 9/10');
});

test('AC-09-51 同卡进行中再发显示 J24 prep.task_in_progress', async ({ page }) => {
  world.holdBreakdown = true;
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect.poll(() => world.releaseHold !== null).toBe(true);
  // 第一发还停在 202 上。成功回写会清掉红字，所以先等 409 再放行。
  const second = page.waitForResponse(
    (response) =>
      response.url().includes('/breakdown') &&
      response.request().method() === 'POST' &&
      response.status() === 409,
  );
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const again = await second;
  const body = (await again.json()) as { code?: string; details?: { phase?: string } };
  expect(body.code).toBe('TASK_IN_PROGRESS');
  expect(body.details?.phase).toBe('running');
  const j24 = page.locator('[data-cell="J24"][data-copy-key="prep.task_in_progress"]');
  await expect(j24).toHaveText(COPY['prep.task_in_progress']);
  await expect(page.getByTestId('inline-error')).toHaveAttribute(
    'data-copy-key',
    'prep.task_in_progress',
  );
  await expect(
    page.getByRole('status').filter({ hasText: COPY['prep.task_in_progress'] }),
  ).toBeVisible();
  await expect(page.getByTestId('generate')).toBeDisabled();
  world.releaseHold?.();
  world.releaseHold = null;
});

test('AC-09-52 过受理日 24 点重试显示 J23 prep.retry_expired', async ({ page }) => {
  world.failAt = 'match';
  await createCard(page);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await pumpUntil(page, page.locator('[data-copy-key="prep.step_failed"]'));
  world.expired = true;
  const pending = page.waitForResponse(
    (response) => response.url().includes('/retry') && response.request().method() === 'POST',
  );
  await page.getByTestId('retry-step').click();
  const res = await pending;
  expect(res.status()).toBe(409);
  expect(((await res.json()) as { code?: string }).code).toBe('RETRY_EXPIRED');
  const j23 = page.locator('[data-cell="J23"][data-copy-key="prep.retry_expired"]');
  await expect(j23).toBeVisible();
  await expect(j23).toHaveText(COPY['prep.retry_expired']);
  await expect(page.getByTestId('inline-error')).toHaveAttribute(
    'data-copy-key',
    'prep.retry_expired',
  );
  await expect(page.getByTestId('retry-step')).toHaveCount(0);
  await expect(page.getByTestId('generate')).toHaveText('重新生成');
  await page.clock.fastForward(35_000);
  await openSettings(page);
  await expect(jobprep(page)).toHaveAttribute('data-used', '0');
  await expect(jobprep(page)).toHaveAttribute('data-reserved', '0');
});
