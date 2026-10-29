/**
 * 登录 OTP 步骤，从 smoke.spec.ts 抽出。T39-02…05 复用这里。
 * 浏览器 MSW：old@example.com 已引导，new@example.com 进引导。验证码固定 123456。
 * access token 只在内存里，登录后的跳转必须走客户端路由，不能整页 goto。
 */
import { expect, type Page, type Response } from '@playwright/test';

export const OTP = '123456';

/** 打开邮箱弹层并等到「获取验证码」可点。不填邮箱、不发码。 */
export async function openEmailDialog(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  const send = dialog.getByTestId('send-code');
  await expect(send).toHaveText('获取验证码');
  await expect(send).toBeEnabled();
  return dialog;
}

export async function sendCode(page: Page, email: string) {
  const dialog = await openEmailDialog(page);
  await dialog.getByTestId('email').fill(email);
  const send = dialog.getByTestId('send-code');
  await send.click();
  await expect(send).toHaveText(/\d+s 后重发/);
  await expect(send).toBeDisabled();
  return dialog;
}

export async function verify(page: Page, email: string): Promise<Response> {
  const dialog = await sendCode(page, email);
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/auth/verify') && r.request().method() === 'POST',
  );
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  return pending;
}

/** 已引导用户验证通过并停在 P04。 */
export async function loginOnboarded(page: Page, email = 'old@example.com') {
  const res = await verify(page, email);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  return res;
}
