/** T84-03：chromium。应用 38403。密钥只进子进程。隔离门禁库，不读试用栈。 */
import { defineConfig, devices } from '@playwright/test';
import { applyIsolatedGate } from './e2e-local/isolated-env';

const APP = 'http://127.0.0.1:38403';
const loaded = applyIsolatedGate();
const db = { url: loaded.apiUrl, anon: loaded.anon, service: loaded.service };
const childEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value === 'string') childEnv[key] = value;
}
// prettier-ignore
Object.assign(childEnv, {
  APP_ENV: 'dev', VERCEL_ENV: 'development', AUTH_USE_SUPABASE_OTP: 'true',
  PREP_REPO: 'supabase', PPT_REPO: 'supabase',
  NEXT_PUBLIC_API_MOCKING: 'disabled', NEXT_TELEMETRY_DISABLED: '1',
  SUPABASE_URL: db.url, SUPABASE_ANON_KEY: db.anon, SUPABASE_SERVICE_ROLE_KEY: db.service,
  LLM_PROVIDER: 'mock', EMBEDDING_PROVIDER: 'mock', LLM_MODE: 'mock',
  XAI_API_KEY: '', OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '', LLM_BRIDGE_TOKEN: '',
  HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '',
  NO_PROXY: '127.0.0.1,localhost',
  PLAYWRIGHT_BROWSERS_PATH: 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers',
});
process.env.SUPABASE_URL = db.url;
process.env.SUPABASE_ANON_KEY = db.anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = db.service;
process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers';

// prettier-ignore
export default defineConfig({
  testDir: './e2e-local',
  testMatch: ['detail-states.spec.ts'],
  fullyParallel: false,
  workers: 1, timeout: 180_000, expect: { timeout: 45_000 },
  use: { baseURL: APP, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' },
  webServer: {
    command: 'node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 38403',
    url: `${APP}/login`, timeout: 240_000, reuseExistingServer: false, env: childEnv,
  },
  projects: [{
    name: 'chromium',
    use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
  }],
});
