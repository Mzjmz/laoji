/**
 * T42-08：P12 对话会话列表。浏览器 MSW，只在 Chromium 上跑。
 * 登录后用客户端链接进入 /chat（整页 goto 会丢掉内存里的 access token）。
 * 选择器用 getByRole。不改 src/mocks/fe-b-chat.ts、chat-quota.spec.ts。
 * 新建会话的 updated_at 都是当前时间。列表 GET 里把指定标题改成 2020，
 * 分组仍由页面的 groupByDay 计算，用来覆盖「今天 / 更早」。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const TODAY = '今天的会话';
const EARLIER = '更早的会话';
const RENAMED = '改名之后';
const NOTE = '检查点怎么做';

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');
test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(90_000);

function listUrl(url: string) {
  return /\/api\/v1\/conversations(?:\?|$)/.test(url);
}

function row(page: Page, title: string) {
  return page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: title, exact: true }),
  });
}

function group(page: Page, name: '今天' | '更早') {
  return page.getByRole('heading', { name, exact: true, level: 2 }).locator('..');
}

async function openChat(page: Page) {
  await page.getByRole('link', { name: '对话', exact: true }).click();
  await expect(page).toHaveURL(/\/chat(?:\?|$)/);
  await expect(page.getByRole('button', { name: '+ 新建对话', exact: true })).toBeVisible();
}

/** 等到这条变成当前会话。只看 URL 会把「已经在别的会话上」当成点开了。 */
async function openListed(page: Page, title: string) {
  const button = row(page, title).getByRole('button', { name: title, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'true');
}

async function createConversation(page: Page) {
  const pending = page.waitForResponse(
    (response) => response.request().method() === 'POST' && listUrl(response.url()),
  );
  await page.getByRole('button', { name: '+ 新建对话', exact: true }).click();
  const created = await pending;
  expect(created.ok()).toBeTruthy();
  await expect(page.getByRole('button', { name: '未命名', exact: true })).toBeVisible();
  await expect(
    group(page, '今天').getByRole('button', { name: '未命名', exact: true }),
  ).toBeVisible();
}

async function renameConversation(page: Page, from: string, to: string) {
  const item = row(page, from);
  await item.getByRole('button', { name: '会话菜单', exact: true }).click();
  await item.getByRole('button', { name: '重命名', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '重命名' });
  await dialog.getByRole('textbox', { name: '会话标题', exact: true }).fill(to);
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().includes('/api/v1/conversations/'),
  );
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  expect((await pending).ok()).toBeTruthy();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: to, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: from, exact: true })).toHaveCount(0);
}

async function searchConversations(page: Page, q: string): Promise<Response> {
  const pending = page.waitForResponse((response) => {
    if (response.request().method() !== 'GET' || !listUrl(response.url())) return false;
    return (new URL(response.url()).searchParams.get('q') ?? '') === q;
  });
  await page.getByRole('textbox', { name: '搜索会话', exact: true }).fill(q);
  return pending;
}

/** 只改列表响应里的 updated_at。页面重新分组，mock 里的存储不动。 */
async function showAsEarlier(page: Page, titles: string[]) {
  await page.evaluate((older) => {
    const orig = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await orig(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method !== 'GET' || !/\/api\/v1\/conversations(?:\?|$)/.test(url)) return res;
      const data = (await res.clone().json()) as {
        items?: { title?: string | null; updated_at?: string }[];
      };
      let changed = false;
      for (const item of data.items ?? []) {
        if (item.title && older.includes(item.title)) {
          item.updated_at = '2020-01-01T00:00:00.000Z';
          changed = true;
        }
      }
      if (!changed) return res;
      const headers = new Headers(res.headers);
      headers.delete('content-length');
      return new Response(JSON.stringify(data), {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    }) as typeof window.fetch;
  }, titles);
}

test('AC-10-3 P12 新建会话、按今天和更早分组、搜索、重命名，删除后刷新仍不在列表', async ({
  page,
}) => {
  await loginOnboarded(page);
  await openChat(page);
  await expect(page.getByRole('heading', { name: '今天', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '更早', exact: true })).toHaveCount(0);

  await createConversation(page);
  await renameConversation(page, '未命名', EARLIER);
  await createConversation(page);
  await renameConversation(page, '未命名', TODAY);
  await expect(group(page, '今天').getByRole('button', { name: TODAY, exact: true })).toBeVisible();
  await expect(
    group(page, '今天').getByRole('button', { name: EARLIER, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: '更早', exact: true })).toHaveCount(0);

  await showAsEarlier(page, [EARLIER]);
  const grouped = await searchConversations(page, '会话');
  expect(grouped.ok()).toBeTruthy();
  expect(new URL(grouped.url()).searchParams.get('type')).toBe('chat');
  await expect(group(page, '今天').getByRole('button', { name: TODAY, exact: true })).toBeVisible();
  await expect(
    group(page, '更早').getByRole('button', { name: EARLIER, exact: true }),
  ).toBeVisible();
  await expect(group(page, '今天').getByRole('button', { name: EARLIER, exact: true })).toHaveCount(
    0,
  );
  await expect(group(page, '更早').getByRole('button', { name: TODAY, exact: true })).toHaveCount(
    0,
  );

  await openListed(page, EARLIER);
  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/conversations\/[^/]+\/messages(?:\?|$)/.test(response.url()),
  );
  await page.getByRole('textbox', { name: '继续说…', exact: true }).fill(NOTE);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  expect((await sent).ok()).toBeTruthy();

  const byNote = await searchConversations(page, NOTE);
  expect(byNote.ok()).toBeTruthy();
  await expect(page.getByRole('button', { name: EARLIER, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: TODAY, exact: true })).toHaveCount(0);
  await expect(
    page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: '会话菜单', exact: true }) }),
  ).toHaveCount(1);
  await expect(
    group(page, '更早').getByRole('button', { name: EARLIER, exact: true }),
  ).toBeVisible();

  const byTitle = await searchConversations(page, '今天的');
  expect(byTitle.ok()).toBeTruthy();
  await expect(group(page, '今天').getByRole('button', { name: TODAY, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: EARLIER, exact: true })).toHaveCount(0);

  const none = await searchConversations(page, '没有这回事');
  expect(none.ok()).toBeTruthy();
  await expect(page.getByRole('paragraph').filter({ hasText: '没有匹配的会话' })).toBeVisible();
  await expect(page.getByRole('button', { name: TODAY, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: EARLIER, exact: true })).toHaveCount(0);

  // 空关键词的列表在 30s staleTime 内可能不再发 GET，清空后直接看分组。
  await page.getByRole('textbox', { name: '搜索会话', exact: true }).fill('');
  await expect(group(page, '今天').getByRole('button', { name: TODAY, exact: true })).toBeVisible();
  await expect(
    group(page, '更早').getByRole('button', { name: EARLIER, exact: true }),
  ).toBeVisible();

  await renameConversation(page, TODAY, RENAMED);
  await expect(
    group(page, '今天').getByRole('button', { name: RENAMED, exact: true }),
  ).toBeVisible();

  const item = row(page, RENAMED);
  await item.getByRole('button', { name: '会话菜单', exact: true }).click();
  await item.getByRole('button', { name: '删除', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '删除会话？' });
  await expect(
    dialog.getByRole('paragraph').filter({ hasText: '删除后这份会话不再出现在列表里。' }),
  ).toBeVisible();
  const removed = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' && response.url().includes('/api/v1/conversations/'),
  );
  await dialog.getByRole('button', { name: '删除', exact: true }).click();
  expect((await removed).status()).toBe(204);
  await expect(page.getByRole('button', { name: RENAMED, exact: true })).toHaveCount(0);
  await expect(
    group(page, '更早').getByRole('button', { name: EARLIER, exact: true }),
  ).toBeVisible();

  await page.getByRole('link', { name: '知识库', exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge/);
  await openChat(page);
  await expect(page.getByRole('button', { name: RENAMED, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: EARLIER, exact: true })).toBeVisible();

  // 整页刷新会重新执行 fe-b-chat 的 reset()，未删除的会话也不会留下。
  // 这里只确认登录还在，且已删除的标题没有回来。会话还在靠上面的客户端返回。
  await page.reload();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole('button', { name: '+ 新建对话', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: RENAMED, exact: true })).toHaveCount(0);
});
