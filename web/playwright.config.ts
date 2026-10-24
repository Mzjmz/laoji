import { defineConfig, devices } from '@playwright/test';

/**
 * C12：Chromium 桌面 + WebKit iPhone 视口，页面走浏览器 MSW
 * （NEXT_PUBLIC_API_MOCKING=enabled，不连外部服务）。
 * 本机浏览器目录由 PLAYWRIGHT_BROWSERS_PATH 指向，不要在配置里写死。
 */
const PORT = 3312;
const baseURL = `http://127.0.0.1:${PORT}`;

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
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit-iphone', use: { ...devices['iPhone 13'] } },
  ],
});
