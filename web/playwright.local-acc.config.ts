import { defineConfig, devices } from '@playwright/test';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers';
const chrome = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } };
export default defineConfig({
  testDir: './e2e-local', fullyParallel: false, workers: 1, retries: 0, timeout: 180_000,
  expect: { timeout: 20_000 }, reporter: 'list',
  use: { baseURL: process.env.TRIAL_URL?.trim() || 'http://127.0.0.1:3001', trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' },
  projects: [
    { name: 'login', testMatch: 'acc-login.spec.ts', use: chrome },
    { name: 'knowledge', testMatch: 'acc-knowledge.spec.ts', dependencies: ['login'], use: chrome },
    { name: 'settings', testMatch: 'acc-settings.spec.ts', dependencies: ['knowledge'], use: chrome },
  ],
});
