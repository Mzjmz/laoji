/**
 * T48-03：检索与问答护栏。浏览器 MSW，只在 Chromium 上跑。
 * 不重复 search.spec（关键词、模式、空结果、翻页、加载失败）
 * 和 ask-panel.spec（引用、中断、达限）。
 * 登录用 e2e/helpers/login.ts。登录后的跳转走客户端路由。
 * 请求头只加在页面 fetch 上。不改业务 src，不加可见文案。
 *
 * AC-07-5：浏览器里没有 MockEmbedder。fe-b-knowledge 把查询中的
 * [mock:degraded] 当成嵌入失败：去掉标记后仍做关键词匹配，
 * 响应 degraded=true、mode_used=keyword。不用 x-mock-scenario，
 * 那个头会落到空的 search 桩，关键词结果会丢。
 */
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { openAskPanel } from './helpers/ask';
import { loginOnboarded } from './helpers/login';

const SEEDED_TITLE = '星型模型和雪花模型的区别';
const SPACE_A = '数据开发';
const SPACE_B = '乙空间';
const B_TITLE = '星型只在乙空间';
const DEGRADED_QUERY = `星型[mock:degraded]`;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function openSearch(page: Page) {
  await page.getByTestId('to-search').click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
}

async function submitSearch(page: Page, q: string): Promise<Response> {
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/search') && r.request().method() === 'POST',
  );
  await page.getByTestId('search-input').fill(q);
  await page.getByTestId('search-submit').click();
  return pending;
}

/** 在种子空间之外再放一条含「星型」的条目，用来证明筛选真的丢掉了它。 */
async function addOtherSpaceHit(page: Page): Promise<string> {
  return page.evaluate(
    async ({ spaceB, title }) => {
      const spaces = (await fetch('/api/v1/spaces').then((r) => r.json())) as {
        id?: string;
        name?: string;
      }[];
      const a = spaces.find((s) => s.name === '数据开发');
      if (!a?.id) throw new Error('no space A');
      const created = await fetch('/api/v1/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: spaceB, type: 'custom' }),
      });
      if (!created.ok) throw new Error(`space ${created.status}`);
      const b = (await created.json()) as { id?: string };
      const entry = await fetch('/api/v1/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          space_id: b.id,
          title,
          content_md: '星型',
          difficulty: 'mid',
          status: 'active',
        }),
      });
      if (!entry.ok) throw new Error(`entry ${entry.status}`);
      return a.id;
    },
    { spaceB: SPACE_B, title: B_TITLE },
  );
}

test('AC-07-4 筛选空间 A：结果只来自 A', async ({ page }) => {
  await loginOnboarded(page);
  const spaceA = await addOtherSpaceHit(page);
  await openSearch(page);

  const all = await submitSearch(page, '星型');
  expect(all.ok()).toBe(true);
  expect(all.request().postDataJSON()).toMatchObject({ query: '星型' });
  expect(all.request().postDataJSON().space_ids).toBeUndefined();
  await expect(page.getByTestId('search-hit')).toHaveCount(2);
  await expect(page.getByRole('link', { name: SEEDED_TITLE })).toBeVisible();
  await expect(page.getByRole('link', { name: B_TITLE })).toBeVisible();

  await page.getByTestId('search-space').selectOption({ label: SPACE_A });
  const filtered = await submitSearch(page, '星型');
  expect(filtered.ok()).toBe(true);
  expect(filtered.request().postDataJSON()).toMatchObject({
    query: '星型',
    space_ids: [spaceA],
  });
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  const hit = page.getByTestId('search-hit');
  await expect(hit.getByRole('link', { name: SEEDED_TITLE })).toBeVisible();
  await expect(hit).toContainText(SPACE_A);
  await expect(hit).not.toContainText(SPACE_B);
  await expect(page.getByRole('link', { name: B_TITLE })).toHaveCount(0);
});

test('AC-07-5 MockEmbedder 故障时显示 search.degraded，关键词结果仍在', async ({ page }) => {
  await loginOnboarded(page);
  await openSearch(page);
  const res = await submitSearch(page, DEGRADED_QUERY);
  expect(res.ok()).toBe(true);
  expect(res.request().postDataJSON()).toMatchObject({ query: DEGRADED_QUERY, mode: 'hybrid' });
  expect(await res.json()).toMatchObject({
    degraded: true,
    mode_used: 'keyword',
    total: 1,
  });
  const banner = page.getByTestId('search-degraded');
  await expect(banner).toHaveAttribute('data-copy-key', 'search.degraded');
  await expect(banner).toHaveText(COPY['search.degraded']);
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 关键词检索');
  const hit = page.getByTestId('search-hit');
  await expect(hit).toHaveCount(1);
  await expect(hit.getByRole('link', { name: SEEDED_TITLE })).toBeVisible();
  await expect(hit.getByTestId('match-type')).toHaveText('关键词命中');
  await expect(page.locator('[data-page="P07"] [data-copy-key="common.load_failed"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-page="P07"] [data-cell="S29"]')).toHaveCount(0);
});

/** 1440 低于知识库右栏断点 1600，问老己在主区底部折叠栏。 */
test.describe('问答页', () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };
  type ArmWindow = Window & { __laojiArm?: ArmRule[] };

  async function installFetchArm(page: Page) {
    await page.addInitScript(() => {
      const w = window as ArmWindow;
      w.__laojiArm = [];
      const orig = window.fetch.bind(window);
      window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const hit = (w.__laojiArm ?? []).find(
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
      (window as ArmWindow).__laojiArm = next;
    }, rules);
  }

  function qaQuota(page: Page): Locator {
    return page.getByTestId('shell-quota').locator('[data-quota="qa_daily"]');
  }

  async function openAsk(page: Page) {
    await loginOnboarded(page);
    const panel = await openAskPanel(page);
    await expect(panel.getByRole('heading', { name: '问老己' })).toBeVisible();
    const scope = panel.getByRole('combobox', { name: '范围' });
    await expect(scope).toBeVisible();
    await scope.selectOption({ label: '当前空间' });
    await expect(qaQuota(page)).toContainText('今日剩余 50/50');
    return panel;
  }

  async function sendQuestion(panel: Locator, text: string): Promise<Response> {
    const page = panel.page();
    const pending = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(response.url()),
      { timeout: 20_000 },
    );
    await panel.getByRole('textbox', { name: '继续追问…' }).fill(text);
    await panel.getByRole('button', { name: '发送' }).click();
    return pending;
  }

  test.beforeEach(async ({ page }) => {
    await installFetchArm(page);
  });

  test('AC-08-8 问答页固定显示「AI 生成，仅供参考」', async ({ page }) => {
    const panel = await openAsk(page);
    const note = panel.locator('[data-copy-key="ai.disclaimer"]');
    await expect(note).toHaveCount(1);
    await expect(note).toBeVisible();
    await expect(note).toHaveText(COPY['ai.disclaimer']);
    await expect(panel.locator('article[data-role="assistant"]')).toHaveCount(0);
  });

  test('AC-08-2 无依据显示 qa.no_kb 与 qa.non_kb_tag，问答计 1 次', async ({ page }) => {
    const panel = await openAsk(page);
    await expect(panel.locator('[data-copy-key="ai.disclaimer"]')).toHaveText(
      COPY['ai.disclaimer'],
    );
    await arm(page, [
      {
        urlIncludes: '/messages',
        method: 'POST',
        headers: { 'x-chat-hybrid': '0.34', 'x-chat-vector': '0.44' },
      },
    ]);

    const streamed = await sendQuestion(panel, '没有依据的问题');
    expect(streamed.ok()).toBe(true);
    expect(streamed.request().headers()['x-chat-hybrid']).toBe('0.34');
    expect(streamed.request().headers()['x-chat-vector']).toBe('0.44');
    const raw = new TextDecoder().decode(await streamed.body());
    expect(raw).toContain('event: done');
    expect(raw).toContain('"no_kb_hit":true');
    expect(raw).toContain('"quota_remaining":49');
    expect(raw).not.toContain('event: citations');

    const bubble = panel.locator('article[data-role="assistant"]');
    await expect(bubble).toHaveCount(1);
    await expect(bubble.locator('[data-cell="S13"]')).toBeVisible();
    await expect(bubble.locator('[data-copy-key="qa.no_kb"]')).toHaveText(COPY['qa.no_kb']);
    await expect(bubble.locator('[data-copy-key="qa.non_kb_tag"]')).toHaveText(
      COPY['qa.non_kb_tag'],
    );
    await expect(bubble.locator('a[data-cite-card]')).toHaveCount(0);
    await expect(qaQuota(page)).toContainText('今日剩余 49/50');
    await expect(panel.locator('[data-copy-key="ai.disclaimer"]')).toHaveCount(1);
    await expect(panel.locator('[data-copy-key="ai.disclaimer"]')).toHaveText(
      COPY['ai.disclaimer'],
    );
  });
});
