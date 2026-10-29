/**
 * T43-08：/settings 改昵称、21 个码点、上传头像、今日剩余。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。
 * 选择器用 getByRole / getByLabel。不点「退出登录」（T41-04 已覆盖）。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { t } from '@/lib/i18n';
import { loginOnboarded } from './helpers/login';

/** 附录 F profile.nickname_too_long。 */
const NICK_TEXT = t('profile.nickname_too_long');
const NEXT = '皇阿玛';
/** 1×1 PNG。只用来走过上传，不进仓库资产。 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * 浏览器 mock 的今日剩余。qa_daily 由 fe-b-chat 覆盖成 50，其余来自 fixtures.getQuota。
 * 额度卡不列出 export_daily。
 */
const REMAINING = [
  ['问答', '50 / 50 剩余', '已用 0', '预留 0'],
  ['AI 整理', '26 / 30 剩余', '已用 4', '预留 0'],
  ['岗位解析', '8 / 10 剩余', '已用 2', '预留 0'],
  ['押题', '5 / 5 剩余', '已用 0', '预留 0'],
  ['PPT 生成', '2 / 3 剩余', '已用 1', '预留 0'],
] as const;

type Case = (args: { page: Page }) => Promise<void>;
/** Playwright 的预期失败是 test.fail；调用形如仓库要求的 it.fails(标题, 用例)。 */
const it = Object.assign(test, {
  fails(title: string, body: Case) {
    test.fail(title, body);
  },
});

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function api(response: Response, method: string, path: string) {
  return response.request().method() === method && new URL(response.url()).pathname === path;
}

async function openSettings(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '昵称' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await loginOnboarded(page);
  await openSettings(page);
});

test('改昵称成功后刷新仍保持', async ({ page }) => {
  const input = page.getByRole('textbox', { name: '昵称' });
  await expect(input).toHaveValue('');
  await input.fill(NEXT);
  const pending = page.waitForResponse((response) => api(response, 'PATCH', '/api/v1/me'));
  await page.getByRole('button', { name: '保存昵称' }).click();
  const saved = await pending;
  expect(saved.ok()).toBe(true);
  expect(saved.request().postDataJSON()).toEqual({ nickname: NEXT });
  await expect(input).toHaveValue(NEXT);
  await expect(page.getByRole('banner').getByText(NEXT, { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '昵称' })).toHaveValue(NEXT);
  await expect(page.getByRole('banner').getByText(NEXT, { exact: true })).toBeVisible();
});

it.fails('AC-15-4 昵称 21 个码点提示 profile.nickname_too_long，且不提交', async ({ page }) => {
  // DEFECT: NicknameForm 的 maxLength={20} 让浏览器按 UTF-16 码元截断。
  // fill 21 个「名」只留下 20 个，aria-invalid 仍是 false，不出现 profile.nickname_too_long。
  // 点保存会把截断后的 20 个字 PATCH 出去。码点校验只在值已经超过 20 时才拦，键盘和 fill 都到不了。
  // limits-consistency 要求这个 maxlength 与后端 20 对齐，所以不改 NicknameForm。
  const value = '名'.repeat(21);
  expect([...value].length).toBe(21);
  const patches: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'PATCH') return;
    if (new URL(req.url()).pathname !== '/api/v1/me') return;
    patches.push(req.postData() ?? '');
  });
  const input = page.getByRole('textbox', { name: '昵称' });
  await input.fill(value);
  expect([...(await input.inputValue())].length).toBe(21);
  const form = page.getByRole('form', { name: '账号' });
  await expect(form.getByRole('alert')).toHaveText(NICK_TEXT);
  await page.getByRole('button', { name: '保存昵称' }).click();
  expect(patches).toEqual([]);
  await expect(input).toHaveValue(value);
});

test('上传头像后顶栏头像更新', async ({ page }) => {
  const region = page.getByRole('region', { name: '头像' });
  await expect(region.getByRole('img', { name: '头像' })).toHaveCount(0);
  const posted = page.waitForResponse((response) => api(response, 'POST', '/api/v1/me/avatar'));
  const patched = page.waitForResponse((response) => api(response, 'PATCH', '/api/v1/me'));
  await region.locator('input[type="file"]').setInputFiles({
    name: 'face.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  const upload = await posted;
  expect(upload.ok()).toBe(true);
  const uploaded = (await upload.json()) as { avatar_file_id?: string; avatar_url?: string };
  expect(uploaded.avatar_file_id).toBeTruthy();
  expect(uploaded.avatar_url).toBeTruthy();
  const bound = await patched;
  expect(bound.ok()).toBe(true);
  expect(bound.request().postDataJSON()).toEqual({ avatar_file_id: uploaded.avatar_file_id });
  const url = uploaded.avatar_url ?? '';
  await expect(region.getByRole('img', { name: '头像' })).toHaveAttribute('src', url);
  await expect(page.getByRole('banner').getByRole('img', { name: '头像' })).toHaveAttribute(
    'src',
    url,
  );

  await page.reload();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('img', { name: '头像' })).toHaveAttribute(
    'src',
    url,
  );
  await expect(
    page.getByRole('region', { name: '头像' }).getByRole('img', { name: '头像' }),
  ).toHaveAttribute('src', url);
});

test('QuotaCard 显示各项今日剩余', async ({ page }) => {
  const card = page.getByRole('region', { name: '今日剩余额度' });
  await expect(card.getByRole('heading', { name: '今日剩余额度' })).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(REMAINING.length);
  for (const [label, remaining, used, reserved] of REMAINING) {
    const row = card.getByRole('listitem').filter({ hasText: label });
    await expect(row).toContainText(remaining);
    await expect(row).toContainText(used);
    await expect(row).toContainText(reserved);
  }
  await expect(card.getByRole('listitem').filter({ hasText: '导出' })).toHaveCount(0);
  await expect(card.getByRole('link', { name: '导出' })).toBeVisible();
});
