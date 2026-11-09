/**
 * T85-03：详情「AI 整理此条目」进行中反馈。浏览器 MSW，只在 Chromium 上跑。
 * 延迟包在页面 fetch 上，不连 3001，不连 55321–55324。
 */
import { expect, test, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

const SEEDED = '星型模型和雪花模型的区别';
const DELAY_MS = 2_500;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

async function openSeeded(page: Page) {
  await loginOnboarded(page);
  await expect(page.getByRole('link', { name: SEEDED })).toBeVisible();
  await page.getByRole('link', { name: SEEDED }).click();
  await expect(page.getByRole('heading', { level: 1, name: SEEDED })).toBeVisible();
}

/** 只拖住 POST /organize（不含 confirm），让进行中文案停得住。 */
async function delayOrganize(page: Page) {
  await page.evaluate((delay) => {
    const current = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const organize =
        method === 'POST' && url.includes('/api/v1/organize') && !url.includes('/confirm');
      if (!organize) return current(input, init);
      return new Promise<Response>((resolve, reject) => {
        setTimeout(() => {
          current(input, init).then(resolve, reject);
        }, delay);
      });
    }) as typeof window.fetch;
  }, DELAY_MS);
}

test('点 AI 整理此条目后 1 秒内出现 organize.running，完成后打开对比', async ({ page }) => {
  await openSeeded(page);
  await delayOrganize(page);
  const button = page.getByTestId('organize-entry');
  await expect(button).toBeEnabled();
  await button.click();
  const running = page.locator('[data-copy-key="organize.running"]');
  await expect(running).toBeVisible({ timeout: 1_000 });
  await expect(running).toHaveText(COPY['organize.running']);
  await expect(page.locator('[data-testid="organize-running"]')).toHaveAttribute(
    'aria-live',
    'polite',
  );
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-loading-dots] [data-bead="blue"]')).toBeVisible();
  await expect(page.locator('[data-loading-dots] [data-bead="pink"]')).toBeVisible();
  await expect(page.locator('[data-loading-dots] [data-bead="orange"]')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'AI 整理此条目' })).toBeVisible();
  await expect(page.locator('[data-page="P06-compare"]')).toBeVisible();
  await expect(running).toHaveCount(0);
  await expect(button).toBeEnabled();
});
