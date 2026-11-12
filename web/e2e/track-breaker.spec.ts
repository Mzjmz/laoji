/**
 * T50-05：埋点白名单与熔断。浏览器 MSW，只在 Chromium 上跑。
 * 登录用 e2e/helpers/login.ts。直调 GET /quota 与建会话用 page.evaluate(fetch)，
 * 这样请求走页面 fetch，会进 MSW。熔断 503 用 page.route 注入。
 * MSW 的 service worker 会先吃掉页面请求，page.route 看不见。
 * 发熔断那一下之前向 worker 送 MOCK_DEACTIVATE，让这次请求落到 page.route；
 * 断言之后再 MOCK_ACTIVATE。不改 web/src，不加可见文案。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { FRONTEND_EVENTS, type FrontendEvent } from '@/lib/track';
import { loginOnboarded } from './helpers/login';
import { openSettings as openSettingsMenu } from './helpers/shell';

const EMAIL = 'old@example.com';
const SEARCH_QUERY = 'jd_text resume_snapshot secret@search.example 检索正文';
const QUESTION = 'jd_text resume_text secret@qa.example 问答正文';
const CIRCUIT_QUESTION = '熔断这一句';

const FORBIDDEN = new Set([
  'email',
  'email_domain',
  'jd',
  'jd_text',
  'resume',
  'resume_text',
  'resume_snapshot',
  'self_intro',
  'question',
  'question_text',
  'questions',
  'content',
  'content_md',
  'text',
  'prompt',
  'query',
  'body',
]);

const CIRCUIT_BODY = JSON.stringify({
  code: 'AI_CIRCUIT_OPEN',
  message: 'AI_CIRCUIT_OPEN',
  details: {},
  request_id: 'e2e-circuit',
});

type Tracked = { name?: string; props?: Record<string, unknown> };
type Usage = { key: string; used: number; reserved: number };
type CardRow = { key: string; used: string; reserved: string };

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function allowOf(name: string): readonly string[] | undefined {
  if (!(name in FRONTEND_EVENTS)) return undefined;
  return FRONTEND_EVENTS[name as FrontendEvent];
}

function collectTracks(page: Page): Tracked[] {
  const events: Tracked[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().includes('/api/v1/events')) return;
    const body = req.postDataJSON() as { events?: Tracked[] } | null;
    events.push(...(body?.events ?? []));
  });
  return events;
}

function assertWhitelist(events: Tracked[]) {
  const secrets = [EMAIL, SEARCH_QUERY, QUESTION];
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    const allow = allowOf(event.name ?? '');
    expect(allow, event.name).toBeTruthy();
    const props = event.props ?? {};
    for (const key of Object.keys(props)) {
      expect(allow, `${event.name}.${key}`).toContain(key);
      expect(FORBIDDEN.has(key), key).toBe(false);
    }
    const raw = JSON.stringify(props);
    for (const secret of secrets) expect(raw).not.toContain(secret);
  }
}

async function readUsage(page: Page): Promise<Usage[]> {
  const items = await page.evaluate(async () => {
    const res = await fetch('/api/v1/quota');
    if (!res.ok) throw new Error(`quota ${res.status}`);
    const body = (await res.json()) as {
      items?: { key?: string; used?: number; reserved?: number }[];
    };
    return (body.items ?? []).map((item) => ({
      key: item.key ?? '',
      used: item.used ?? 0,
      reserved: item.reserved ?? 0,
    }));
  });
  return items.sort((a, b) => a.key.localeCompare(b.key));
}

async function readCard(page: Page): Promise<CardRow[]> {
  const rows = page.locator('[data-quota-row]');
  await expect(rows).toHaveCount(6);
  const out: CardRow[] = [];
  const count = await rows.count();
  for (let i = 0; i < count; i += 1) {
    const row = rows.nth(i);
    out.push({
      key: (await row.getAttribute('data-quota-row')) ?? '',
      used: (await row.getAttribute('data-used')) ?? '',
      reserved: (await row.getAttribute('data-reserved')) ?? '',
    });
  }
  return out;
}

async function openSettings(page: Page) {
  await openSettingsMenu(page);
  await expect(page.getByRole('heading', { name: '账号' })).toBeVisible();
  await expect(page.locator('[data-quota-row="qa_daily"]')).toBeVisible();
}

function postWorker(page: Page, message: 'MOCK_ACTIVATE' | 'MOCK_DEACTIVATE') {
  return page.evaluate((msg) => {
    const sw = navigator.serviceWorker.controller;
    if (!sw) throw new Error('no service worker');
    sw.postMessage(msg);
  }, message);
}

test('AC-09-13 登录、问答、搜索的埋点 props 只有白名单键，不含邮箱、正文、JD 和简历', async ({
  page,
}) => {
  const events = collectTracks(page);
  await loginOnboarded(page, EMAIL);

  await expect
    .poll(() => events.some((event) => event.name === 'login_success'), { timeout: 15_000 })
    .toBe(true);
  const loginClick = events.find((event) => event.name === 'login_click');
  const loginOk = events.find((event) => event.name === 'login_success');
  expect(loginClick?.props).toEqual({ method: 'email' });
  expect(loginOk?.props).toEqual({ method: 'email' });

  await page.getByTestId('to-search').click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
  const searched = page.waitForResponse(
    (res) => res.url().includes('/api/v1/search') && res.request().method() === 'POST',
  );
  await page.getByTestId('search-input').fill(SEARCH_QUERY);
  await page.getByTestId('search-submit').click();
  expect((await searched).ok()).toBe(true);
  await expect
    .poll(() => events.some((event) => event.name === 'search'), { timeout: 15_000 })
    .toBe(true);
  const search = events.find((event) => event.name === 'search');
  expect(search?.props).toMatchObject({ mode: 'hybrid', result_count: 0 });
  expect(typeof search?.props?.latency_ms).toBe('number');
  expect(Object.keys(search?.props ?? {}).sort()).toEqual(['latency_ms', 'mode', 'result_count']);

  await page.getByRole('link', { name: '对话' }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await expect(page.getByTestId('composer')).toBeEnabled();
  const streamed = page.waitForResponse(
    (res) => res.request().method() === 'POST' && res.url().includes('/messages'),
  );
  await page.getByTestId('composer').fill(QUESTION);
  await page.getByRole('button', { name: '发送' }).click();
  expect((await streamed).ok()).toBe(true);
  const answer = page.locator('article[data-role="assistant"]');
  await expect(answer).toHaveCount(1);
  await answer.getByRole('button', { name: '有帮助', exact: true }).click();
  await expect
    .poll(() => events.some((event) => event.name === 'qa_feedback'), { timeout: 15_000 })
    .toBe(true);
  const feedback = events.find((event) => event.name === 'qa_feedback');
  expect(feedback?.props).toMatchObject({ value: 'up', job_card_id: null });
  expect(typeof feedback?.props?.answer_id).toBe('string');
  expect(Object.keys(feedback?.props ?? {}).sort()).toEqual(['answer_id', 'job_card_id', 'value']);

  assertWhitelist(events);
});

test('AC-16-5 熔断 503 显示 ai.circuit_open，额度卡已用和预留不变，重试前不自动重发', async ({
  page,
}) => {
  await loginOnboarded(page);
  await openSettings(page);
  const cardBefore = await readCard(page);
  const usageBefore = await readUsage(page);
  expect(usageBefore.find((row) => row.key === 'qa_daily')).toEqual({
    key: 'qa_daily',
    used: 0,
    reserved: 0,
  });

  await page.evaluate(async () => {
    const res = await fetch('/api/v1/conversations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'chat', use_kb: false }),
    });
    if (!res.ok) throw new Error(`create ${res.status}`);
  });
  await page.getByRole('link', { name: '对话' }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  const opened = page.getByRole('button', { name: '未命名' });
  await opened.click();
  await expect(page).toHaveURL(/\/chat\?c=/);
  await expect(opened).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('composer')).toBeEnabled();
  const badge = page.locator('[data-quota="qa_daily"]').first();
  await expect(badge).toContainText('今日剩余 50/50');
  // 发送会 holdOne 把顶栏剩余先减 1。熔断 503 之后靠 GET /quota 回到服务端。
  // 这一段 MSW 已关掉，用发送前的额度原文应答，芯片才能回到 50/50。
  const quotaSnapshot = await page.evaluate(async () => {
    const res = await fetch('/api/v1/quota');
    if (!res.ok) throw new Error(`quota snapshot ${res.status}`);
    return await res.text();
  });

  const circuitPosts: string[] = [];
  const seenPosts: string[] = [];
  let bypass = false;
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    if (!/\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(req.url())) return;
    seenPosts.push(req.postData() ?? '');
  });

  const arm = async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/__pw_bypass_probe') {
      if (!bypass) {
        await route.fallback();
        return;
      }
      await route.fulfill({ status: 204, headers: { 'x-pw-bypass': '1' } });
      return;
    }
    if (req.method() === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(path)) {
      circuitPosts.push(req.postData() ?? '');
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: CIRCUIT_BODY,
      });
      return;
    }
    if (req.method() === 'GET' && path === '/api/v1/quota') {
      if (!bypass) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: quotaSnapshot,
      });
      return;
    }
    if (!bypass) {
      await route.fallback();
      return;
    }
    // 其它接口立刻失败，避免占住连接把熔断那一发卡住。
    await route.abort().catch(() => undefined);
  };
  await page.route('**/api/v1/**', arm);

  try {
    bypass = true;
    await postWorker(page, 'MOCK_DEACTIVATE');
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const res = await fetch('/api/v1/__pw_bypass_probe');
            return res.headers.get('x-pw-bypass');
          }),
        { timeout: 8_000 },
      )
      .toBe('1');

    const denied = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(res.url()),
    );
    await page.getByTestId('composer').fill(CIRCUIT_QUESTION);
    await page.getByRole('button', { name: '发送' }).click();
    const res = await denied;
    expect(res.status()).toBe(503);
    expect((await res.json()) as { code?: string }).toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    expect(circuitPosts).toHaveLength(1);
    expect(circuitPosts[0]).toContain(CIRCUIT_QUESTION);

    const failure = page.locator('[data-cell="S35"]');
    await expect(failure.locator('[data-copy-key="ai.circuit_open"]')).toHaveText(
      COPY['ai.circuit_open'],
    );
    await expect(failure.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(badge).toContainText('今日剩余 50/50');

    await page.waitForTimeout(3_000);
    expect(circuitPosts).toHaveLength(1);
    expect(seenPosts).toHaveLength(1);
    await expect(failure.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(page.locator('[data-copy-key="ai.circuit_open"]')).toHaveText(
      COPY['ai.circuit_open'],
    );
  } finally {
    bypass = false;
    await postWorker(page, 'MOCK_ACTIVATE').catch(() => undefined);
    await page.unroute('**/api/v1/**', arm).catch(() => undefined);
  }

  await expect
    .poll(async () => {
      try {
        return JSON.stringify(await readUsage(page));
      } catch {
        return '';
      }
    })
    .toBe(JSON.stringify(usageBefore));
  await openSettings(page);
  expect(await readCard(page)).toEqual(cardBefore);
  const qa = page.locator('[data-quota-row="qa_daily"]');
  await expect(qa).toContainText('已用 0');
  await expect(qa).toContainText('预留 0');
});
