/**
 * T42-07：/knowledge 右栏问老己（P08）。
 * 浏览器 MSW，只在 Chromium 上跑。登录用 e2e/helpers/login.ts。
 * 知识库控件用 getByRole（T41-09 可能改 test id，不改可见名字）。
 * 请求头只加在页面 fetch 上。不改业务 src，不加可见文案。
 * fe-b-chat 的引用 id 不在知识库种子里。开页前写入 mock 已有的 laoji:mock:kb，
 * 让这三条和夹具同 id，点引用才能打开对应条目。
 */
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { openAskPanel } from './helpers/ask';
import { loginOnboarded } from './helpers/login';

/** 1440 低于知识库右栏断点 1600，问老己在主区底部折叠栏。 */
test.use({ viewport: { width: 1440, height: 1000 } });

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

/** 附录 F qa.interrupted。 */
const INTERRUPTED = t('qa.interrupted');
/** 附录 F quota.exhausted，{功能}=问答。 */
const EXHAUSTED = t('quota.exhausted', { 功能: QUOTA_LABEL.qa_daily });

/** 与 web/src/mocks/fe-b-chat.ts 的 KB 夹具同 id、同标题。 */
const CITED = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    title: '数据倾斜的处理',
    content: '数据开发 · 调度 · 加盐打散',
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    title: 'Flink 检查点',
    content: '数据开发 · 计算 · barrier 对齐',
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    title: '星型模型',
    content: '数据仓库 · 建模 · 事实表居中',
  },
] as const;

const FIRST = CITED[0];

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
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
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

/** 知识库 mock 在模块加载时读 laoji:mock:kb。必须早于页面脚本。 */
async function installCitedEntries(page: Page) {
  await page.addInitScript(
    (rows) => {
      const now = new Date().toISOString();
      const spaceId = '10000000-0000-4000-8000-000000000010';
      const categoryId = '10000000-0000-4000-8000-000000000011';
      const entries = rows.map((row) => ({
        id: row.id,
        space_id: spaceId,
        category_id: categoryId,
        title: row.title,
        content_md: row.content,
        tags: [] as string[],
        difficulty: 'mid',
        status: 'active',
        source_type: 'manual',
        embedding_status: 'ready',
        version: 1,
        excerpt: row.content,
        created_at: now,
        updated_at: now,
      }));
      localStorage.setItem(
        'laoji:mock:kb',
        JSON.stringify({
          seq: entries.length,
          spaces: [
            {
              id: spaceId,
              name: '数据开发',
              type: 'role',
              role_key: 'data_dev',
              description: null,
              icon: null,
              is_system: false,
              entry_count: entries.length,
              updated_at: now,
            },
          ],
          categories: [
            {
              id: categoryId,
              space_id: spaceId,
              parent_id: null,
              name: '数据建模',
              sort: 0,
              entry_count: entries.length,
            },
          ],
          entries,
          organizeUsed: 0,
          organizeDay: '',
          organizeWarnLogged: false,
        }),
      );
    },
    CITED.map((row) => ({ id: row.id, title: row.title, content: row.content })),
  );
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
  await expect(scope).toHaveValue('space');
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

async function sseText(response: Response) {
  return new TextDecoder().decode(await response.body());
}

test.beforeEach(async ({ page }) => {
  await installFetchArm(page);
  await installCitedEntries(page);
});

test('右栏提问后流式回答带引用，点引用打开对应条目', async ({ page }) => {
  const panel = await openAsk(page);
  const streamed = await sendQuestion(panel, '数据倾斜怎么办');
  expect(streamed.ok()).toBe(true);
  expect(streamed.headers()['content-type'] ?? '').toContain('text/event-stream');
  const raw = await sseText(streamed);
  expect(raw).toContain('event: delta');
  expect(raw).toContain('event: citations');
  expect(raw).toContain(FIRST.id);

  const bubble = panel.locator('article[data-role="assistant"]');
  await expect(bubble).toHaveCount(1);
  await expect(bubble).toContainText(FIRST.title);
  const cards = bubble.getByRole('link', { name: /^\[\d+\]\s+\S/ });
  const count = await cards.count();
  expect(count).toBeGreaterThanOrEqual(1);
  expect(count).toBeLessThanOrEqual(5);

  const cite = bubble.getByRole('link', { name: `[1] ${FIRST.title}`, exact: true });
  await expect(cite).toHaveAttribute('href', `/knowledge/entries/${FIRST.id}`);
  await cite.click();
  await expect(page).toHaveURL(new RegExp(`/knowledge/entries/${FIRST.id}$`));
  await expect(page.locator('[data-page="P05-detail"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: FIRST.title, exact: true })).toBeVisible();
});

test('追问中断显示附录 F qa.interrupted，问答次数不变', async ({ page }) => {
  const panel = await openAsk(page);
  const first = await sendQuestion(panel, '先问一次');
  expect(first.ok()).toBe(true);
  await expect(panel.locator('article[data-role="assistant"]')).toHaveCount(1);
  await expect(qaQuota(page)).toContainText('今日剩余 49/50');
  const quota = await qaQuota(page).innerText();

  // x-mock-scenario 会让 fe-b-chat 把 POST messages 让给后面的 handler。中断只用 x-chat-scenario。
  await arm(page, [
    { urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-scenario': 'interrupt' } },
  ]);
  const streamed = await sendQuestion(panel, '中断这一次');
  expect(streamed.ok()).toBe(true);
  const raw = await sseText(streamed);
  expect(raw).toContain('event: delta');
  expect(raw).not.toContain('event: done');

  await expect(panel.getByRole('button', { name: '停止' })).toHaveCount(0);
  const interrupted = panel.locator('article[data-status="interrupted"]');
  await expect(interrupted).toHaveCount(1);
  await expect(interrupted.locator('[data-copy-key="qa.interrupted"]')).toHaveText(INTERRUPTED);
  await expect(interrupted.locator('[data-cell="S14"]')).toBeVisible();
  await expect(interrupted.getByRole('button', { name: '重试' })).toBeVisible();
  await expect(qaQuota(page)).toHaveText(quota);
  await expect(panel.getByRole('textbox', { name: '继续追问…' })).toBeEnabled();
});

test('首问中断显示附录 F qa.interrupted', async ({ page }) => {
  const panel = await openAsk(page);
  await arm(page, [
    { urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-scenario': 'interrupt' } },
  ]);

  const streamed = await sendQuestion(panel, '中断这一次');
  expect(streamed.ok()).toBe(true);
  const raw = await sseText(streamed);
  expect(raw).toContain('event: delta');
  expect(raw).not.toContain('event: done');

  await expect(panel.getByRole('button', { name: '停止' })).toHaveCount(0);
  const note = panel.locator('[data-copy-key="qa.interrupted"]');
  await expect(note).toHaveCount(1);
  await expect(note).toHaveText(INTERRUPTED);
  await expect(qaQuota(page)).toContainText('今日剩余 50/50');
  await expect(panel.getByRole('textbox', { name: '继续追问…' })).toBeEnabled();
});

test('AC-08-3 达限态显示附录 F quota.exhausted，输入和发送禁用', async ({ page }) => {
  const panel = await openAsk(page);
  // fe-b-chat 用 x-chat-used 设定已结算次数。49 再成功一次记成第 50 次，done.quota_remaining 为 0。
  // 不带头 x-mock-scenario：那个头会把 POST messages 让给 FE-A，qaUsed 不动。
  await arm(page, [{ urlIncludes: '/messages', method: 'POST', headers: { 'x-chat-used': '49' } }]);

  const streamed = await sendQuestion(panel, '第五十次');
  expect(streamed.ok()).toBe(true);
  const raw = await sseText(streamed);
  expect(raw).toContain('"quota_remaining":0');

  await expect(panel.getByRole('button', { name: '停止' })).toHaveCount(0);
  const exhausted = panel.locator('[data-copy-key="quota.exhausted"]');
  await expect(exhausted).toHaveCount(1);
  await expect(exhausted).toHaveText(EXHAUSTED);
  await expect(qaQuota(page)).toContainText('今日剩余 0/50');
  await expect(panel.getByRole('textbox', { name: '继续追问…' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '发送' })).toBeDisabled();
});

test('视口 1600：P08 在右栏 aside，页面没有 narrow-ask', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await loginOnboarded(page);
  await expect(page.getByTestId('narrow-ask')).toHaveCount(0);
  const panel = await openAskPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator('aside').locator('[data-page="P08"]')).toBeVisible();
  await expect(panel.getByRole('heading', { name: '问老己' })).toBeVisible();
});
