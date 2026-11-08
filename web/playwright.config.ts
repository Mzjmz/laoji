import { defineConfig, devices } from '@playwright/test';

/**
 * C12：Chromium 桌面 + WebKit iPhone 视口，页面走浏览器 MSW
 * （NEXT_PUBLIC_API_MOCKING=enabled，不连外部服务）。
 * 本机浏览器目录由 PLAYWRIGHT_BROWSERS_PATH 指向，不要在配置里写死。
 *
 * T72-03：仅当 PLAYWRIGHT_BASE_URL 恰好是本机 staging（127.0.0.1:3100）时，
 * 把 baseURL 指过去，不启动 webServer，项目只留 chromium。未设置时仍是上面的本地 mock。
 */
const PORT = 3324;
const STAGING_ORIGIN = 'http://127.0.0.1:3100';
const requested = process.env.PLAYWRIGHT_BASE_URL;
if (requested && requested !== STAGING_ORIGIN) {
  throw new Error('PLAYWRIGHT_BASE_URL only allows http://127.0.0.1:3100');
}
const staging = requested === STAGING_ORIGIN;
const baseURL = staging ? STAGING_ORIGIN : `http://127.0.0.1:${PORT}`;
const chromium = { name: 'chromium', use: { ...devices['Desktop Chrome'] } };
const webkitIphone = { name: 'webkit-iphone', use: { ...devices['iPhone 13'] } };

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
    serviceWorkers: 'allow',
  },
  ...(staging
    ? {}
    : {
        webServer: {
          command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${PORT}`,
          url: baseURL,
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
          env: {
            ...process.env,
            APP_ENV: 'dev',
            NEXT_PUBLIC_API_MOCKING: 'enabled',
          },
        },
      }),
  projects: staging ? [chromium] : [chromium, webkitIphone],
});
