/**
 * T47-06：对话空态、读书空态、书名与作者长度。
 * 浏览器 MSW，只在 Chromium 上跑。登录用 e2e/helpers/login.ts。
 * 不建会话列表、不搜索、不重命名、不删除，也不走存入知识库。
 */
import { expect, test, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

const EXAMPLES = ['chat.example_1', 'chat.example_2', 'chat.example_3'] as const;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');
test.use({ viewport: { width: 1280, height: 800 } });

function mainNav(page: Page) {
  return page.getByRole('navigation', { name: '主导航' });
}

async function openChat(page: Page) {
  await mainNav(page).getByRole('link', { name: '对话', exact: true }).click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
}

async function openReading(page: Page) {
  await mainNav(page).getByRole('link', { name: '读书', exact: true }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
}

function watchConversationPosts(page: Page) {
  const posts: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    if (new URL(req.url()).pathname !== '/api/v1/conversations') return;
    posts.push(req.url());
  });
  return posts;
}

test('AC-10-4 没有对话时显示 S20、3 条示例和 data-pose=wave', async ({ page }) => {
  await loginOnboarded(page);
  await openChat(page);
  const s20 = page.locator('[data-cell="S20"]');
  await expect(s20).toBeVisible();
  await expect(s20.locator('[data-pose="wave"]')).toBeVisible();
  await expect(s20.getByText('想聊点什么？', { exact: true })).toBeVisible();
  for (const key of EXAMPLES) {
    const button = s20.getByRole('button', { name: COPY[key], exact: true });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('data-copy-key', key);
  }
  await expect(s20.locator('[data-copy-key^="chat.example_"]')).toHaveCount(3);
});

test('AC-11-3 没有读书会话时显示 S32', async ({ page }) => {
  await loginOnboarded(page);
  await openReading(page);
  const s32 = page.locator('[data-cell="S32"]');
  await expect(s32).toBeVisible();
  const copy = s32.locator('[data-copy-key="reading.empty"]');
  await expect(copy).toBeVisible();
  await expect(copy).toHaveText(COPY['reading.empty']);
  await expect(s32.locator('[data-pose="empty"]')).toBeVisible();
  await expect(s32.getByRole('button', { name: '新建读书会话', exact: true })).toBeVisible();
});

test('AC-11-1 AC-G-11 书名为空不能创建，作者 51 个字提示 conversation.book_author_too_long', async ({
  page,
}) => {
  await loginOnboarded(page);
  await openReading(page);
  const s32 = page.locator('[data-cell="S32"]');
  await expect(s32).toBeVisible();
  await s32.getByRole('button', { name: '新建读书会话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await expect(dialog).toBeVisible();
  const posts = watchConversationPosts(page);

  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect(dialog.locator('[data-field="book_title"]')).toHaveText('书名不能为空');
  await expect(dialog).toBeVisible();
  await expect(s32).toBeVisible();
  expect(posts).toEqual([]);

  await dialog.getByRole('textbox', { name: '书名', exact: true }).fill('夜航');
  await dialog.getByRole('textbox', { name: '作者', exact: true }).fill('人'.repeat(51));
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  const author = dialog.locator('[data-field="book_author"]');
  await expect(author).toHaveAttribute('data-copy-key', 'conversation.book_author_too_long');
  await expect(author).toHaveText(COPY['conversation.book_author_too_long']);
  await expect(dialog.locator('[data-field="book_title"]')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: '《夜航》' })).toHaveCount(0);
  await expect(s32).toBeVisible();
  expect(posts).toEqual([]);
});
