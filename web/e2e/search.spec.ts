/**
 * T39-01 P07 检索。浏览器 MSW，不出网。
 * 登录后用客户端链接进入检索：整页 goto 会丢掉内存里的 access token。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

const SEEDED_TITLE = '星型模型和雪花模型的区别';
const EMPTY_QUERY = '完全不存在的词';
const PAGE_WORD = '翻页词';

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

async function searchBody(page: Page, act: () => Promise<void>) {
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/search') && r.request().method() === 'POST',
  );
  await act();
  const res = await pending;
  return res.request().postDataJSON() as {
    query?: string;
    mode?: string;
    difficulty?: string;
    offset?: number;
    limit?: number;
  };
}

/** 只给之后的 POST /search 加上 x-mock-error。MSW 启动之后再包 fetch，请求才会进现有 handler。 */
async function armSearchError(page: Page, code: string) {
  await page.evaluate((errorCode) => {
    const current = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/search')) return current(input, init);
      const headers = new Headers(init?.headers);
      if (input instanceof Request) {
        input.headers.forEach((value, key) => {
          if (!headers.has(key)) headers.set(key, value);
        });
      }
      headers.set('x-mock-error', errorCode);
      if (input instanceof Request) return current(new Request(input, { headers }));
      return current(input, { ...init, headers });
    }) as typeof window.fetch;
  }, code);
}

test('AC-07-1 输入关键词出结果与总数，点结果进详情', async ({ page }) => {
  await loginOnboarded(page);
  await openSearch(page);
  const res = await submitSearch(page, '星型');
  expect(res.ok()).toBe(true);
  expect(res.request().postDataJSON()).toMatchObject({ query: '星型', mode: 'hybrid' });
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 混合检索');
  await expect(page.getByTestId('search-result-summary')).toHaveAttribute('data-hit-count', '1');
  const hit = page.getByTestId('search-hit');
  await expect(hit).toHaveCount(1);
  await expect(hit.getByRole('link', { name: SEEDED_TITLE })).toBeVisible();
  await expect(hit.locator('mark')).toHaveText('星型');
  await expect(hit.getByTestId('match-type')).toHaveText('关键词命中');
  await hit.getByRole('link', { name: SEEDED_TITLE }).click();
  await expect(page.locator('[data-page="P05-detail"]')).toBeVisible();
  await expect(page.getByTestId('detail-title')).toHaveText(SEEDED_TITLE);
});

test('切换检索模式和难度筛选', async ({ page }) => {
  await loginOnboarded(page);
  await openSearch(page);
  await submitSearch(page, '星型');
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 混合检索');

  await page.getByTestId('search-mode').selectOption('keyword');
  const keyword = await searchBody(page, () => page.getByTestId('search-submit').click());
  expect(keyword).toMatchObject({ query: '星型', mode: 'keyword' });
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 关键词检索');

  await page.getByTestId('search-mode').selectOption('semantic');
  const semantic = await searchBody(page, () => page.getByTestId('search-submit').click());
  expect(semantic).toMatchObject({ query: '星型', mode: 'semantic' });
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 语义检索');

  const junior = await searchBody(page, () => page.getByTestId('search-difficulty-junior').click());
  expect(junior).toMatchObject({ query: '星型', mode: 'semantic', difficulty: 'junior' });
  await expect(page.locator('[data-cell="S9"]')).toBeVisible();
  await expect(page.getByTestId('search-hit')).toHaveCount(0);

  const mid = await searchBody(page, () => page.getByTestId('search-difficulty-mid').click());
  expect(mid).toMatchObject({ query: '星型', mode: 'semantic', difficulty: 'mid' });
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await expect(page.getByTestId('search-summary')).toHaveText('共 1 条 · 语义检索');
});

test('AC-07-3 无匹配显示空结果态和去问 AI', async ({ page }) => {
  await loginOnboarded(page);
  await openSearch(page);
  const res = await submitSearch(page, EMPTY_QUERY);
  expect(res.ok()).toBe(true);
  const empty = COPY['search.empty'].replace('{q}', EMPTY_QUERY);
  await expect(page.locator('[data-cell="S9"]')).toBeVisible();
  await expect(page.locator('[data-cell="S9"] [data-pose="notfound"]')).toBeVisible();
  await expect(page.getByText(empty)).toBeVisible();
  await expect(page.getByTestId('ask-ai')).toHaveAttribute(
    'href',
    `/chat?q=${encodeURIComponent(EMPTY_QUERY)}`,
  );
  await expect(page.getByTestId('ask-ai')).toHaveText('去问 AI');
  await expect(page.getByTestId('search-hit')).toHaveCount(0);
  await expect(page.getByTestId('search-summary')).toHaveCount(0);
});

test('超过一页时加载更多', async ({ page }) => {
  await loginOnboarded(page);
  await page.evaluate(async (word) => {
    const spaces = (await fetch('/api/v1/spaces').then((r) => r.json())) as { id?: string }[];
    const spaceId = spaces[0]?.id;
    if (!spaceId) throw new Error('no space');
    for (let i = 0; i < 21; i++) {
      const res = await fetch('/api/v1/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          space_id: spaceId,
          title: `${word} ${i}`,
          content_md: word,
          difficulty: 'junior',
        }),
      });
      if (!res.ok) throw new Error(`create ${i} ${res.status}`);
    }
  }, PAGE_WORD);
  await openSearch(page);
  const first = await submitSearch(page, PAGE_WORD);
  expect(first.request().postDataJSON()).toMatchObject({ query: PAGE_WORD, offset: 0, limit: 20 });
  await expect(page.getByTestId('search-hit')).toHaveCount(20);
  await expect(page.getByTestId('search-summary')).toHaveText('共 21 条 · 混合检索');
  const more = page.waitForResponse(
    (r) => r.url().includes('/api/v1/search') && r.request().method() === 'POST',
  );
  await page.getByTestId('search-more').click();
  const second = await more;
  expect(second.request().postDataJSON()).toMatchObject({ offset: 20, limit: 20 });
  await expect(page.getByTestId('search-hit')).toHaveCount(21);
  await expect(page.getByTestId('search-more')).toHaveCount(0);
});

test('x-mock-error 时显示附录 F common.load_failed', async ({ page }) => {
  await loginOnboarded(page);
  await armSearchError(page, 'NOT_FOUND');
  await openSearch(page);
  const res = await submitSearch(page, '星型');
  expect(res.status()).toBe(404);
  expect(res.request().headers()['x-mock-error']).toBe('NOT_FOUND');
  const failed = page.locator('[data-page="P07"] [data-copy-key="common.load_failed"]');
  await expect(failed).toHaveText(COPY['common.load_failed']);
  await expect(page.locator('[data-page="P07"] [data-cell="S29"]')).toBeVisible();
  await expect(
    page.locator('[data-page="P07"]').getByRole('button', { name: '重试' }),
  ).toBeVisible();
  await expect(page.getByTestId('search-hit')).toHaveCount(0);
  await expect(page.locator('[data-page="P07"] [data-pose]')).toHaveCount(0);
});
