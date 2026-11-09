/**
 * T85-01：3324 的 MSW 不满足本机试用条件时，登录弹层不显示 auth.local_mailbox_hint。
 * 只看页面文字。不请求 55324，不连 3001，不改基线 PNG。
 */
import { expect, test } from '@playwright/test';
import { openEmailDialog } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '只在 Chromium 上跑');

test('MSW 登录弹层不显示本机收件箱提示', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await expect(dialog.locator('[data-copy-key="auth.local_mailbox_hint"]')).toHaveCount(0);
  await expect(dialog.getByText('未注册的邮箱验证后自动注册 · 验证码 10 分钟内有效')).toBeVisible();
});
