/**
 * T43-08：/settings 改昵称、21 个码点、上传头像、今日剩余。
 * 浏览器 MSW。登录用 e2e/helpers/login.ts。
 * 选择器用 getByRole / getByLabel。不点「退出登录」（T41-04 已覆盖）。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { loginOnboarded } from './helpers/login';
import { openSettings as openSettingsMenu } from './helpers/shell';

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
 * 额度卡六行都含 export_daily（夹具已用 1、上限 5）。链接名是 QUOTA_LABEL.export_daily。
 */
const REMAINING = [
  [QUOTA_LABEL.qa_daily, '50 / 50 剩余', '已用 0', '预留 0'],
  [QUOTA_LABEL.organize_daily, '26 / 30 剩余', '已用 4', '预留 0'],
  [QUOTA_LABEL.jobprep_daily, '8 / 10 剩余', '已用 2', '预留 0'],
  [QUOTA_LABEL.questions_daily, '5 / 5 剩余', '已用 0', '预留 0'],
  [QUOTA_LABEL.ppt_daily, '2 / 3 剩余', '已用 1', '预留 0'],
  [QUOTA_LABEL.export_daily, '4 / 5 剩余', '已用 1', '预留 0'],
] as const;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function api(response: Response, method: string, path: string) {
  return response.request().method() === method && new URL(response.url()).pathname === path;
}

async function openSettings(page: Page) {
  await openSettingsMenu(page);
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
  await expect(page.getByRole('banner').getByRole('img', { name: NEXT })).toHaveText('皇');

  await page.reload();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '昵称' })).toHaveValue(NEXT);
  await expect(page.getByRole('banner').getByRole('img', { name: NEXT })).toHaveText('皇');
});

test('AC-15-4 昵称 21 个码点提示 profile.nickname_too_long，且不提交', async ({ page }) => {
  // T46-01：去掉 maxLength，按码点判长；超长时出提示、保存按钮禁用、不发 PATCH。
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
  await expect(page.getByRole('button', { name: '保存昵称' })).toBeDisabled();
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
  const top = page.getByTestId('topbar-nickname');
  await expect(top).toHaveAttribute('src', url);
  await expect(top).toHaveAttribute('alt', '');

  await page.reload();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  const topAgain = page.getByTestId('topbar-nickname');
  await expect(topAgain).toHaveAttribute('src', url);
  await expect(topAgain).toHaveAttribute('alt', '');
  await expect(
    page.getByRole('region', { name: '头像' }).getByRole('img', { name: '头像' }),
  ).toHaveAttribute('src', url);
});

test('AC-15-3 QuotaCard 显示各项今日剩余', async ({ page }) => {
  const card = page.getByRole('region', { name: '今日剩余额度' });
  await expect(card.getByRole('heading', { name: '今日剩余额度' })).toBeVisible();
  await expect(card.locator('[data-quota-row]')).toHaveCount(REMAINING.length);
  await expect(card.getByRole('listitem')).toHaveCount(REMAINING.length);
  for (const [label, remaining, used, reserved] of REMAINING) {
    const row = card.getByRole('listitem').filter({ hasText: label });
    await expect(row).toContainText(remaining);
    await expect(row).toContainText(used);
    await expect(row).toContainText(reserved);
  }
  const exported = card.locator('[data-quota-row="export_daily"]');
  await expect(exported).toHaveAttribute('data-limit', '5');
  await expect(exported).toHaveAttribute('data-remaining', '4');
  await expect(exported).toHaveAttribute('data-used', '1');
  await expect(card.getByRole('link', { name: QUOTA_LABEL.export_daily })).toHaveAttribute(
    'href',
    '/settings/export',
  );
  await expect(card.getByText('每天 0 点（北京时间）重置')).toBeVisible();
});
