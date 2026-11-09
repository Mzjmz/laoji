import { defineConfig, devices } from '@playwright/test';
import { applyIsolatedGate } from './e2e-local/isolated-env';

/** T81-02。只 chromium。密钥来自隔离门禁环境，不读试用栈。 */
const PORT = 38102;
const loaded = applyIsolatedGate();
const ORIGIN = loaded.apiUrl;
const keys = { anon: loaded.anon, service: loaded.service };
const baseURL = `http://127.0.0.1:${PORT}`;

process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers';
process.env.SUPABASE_URL = ORIGIN;
process.env.SUPABASE_ANON_KEY = keys.anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = keys.service;

function childEnv(): Record<string, string> {
  return {
    APP_ENV: 'dev',
    AUTH_USE_SUPABASE_OTP: 'true',
    PREP_REPO: 'supabase',
    PPT_REPO: 'supabase',
    NEXT_PUBLIC_API_MOCKING: 'disabled',
    LLM_PROVIDER: 'mock',
    EMBEDDING_PROVIDER: 'mock',
    LLM_MODE: 'mock',
    XAI_API_KEY: '',
    OPENAI_API_KEY: '',
    DEEPSEEK_API_KEY: '',
    LLM_BRIDGE_TOKEN: '',
    SUPABASE_URL: ORIGIN,
    SUPABASE_ANON_KEY: keys.anon,
    SUPABASE_SERVICE_ROLE_KEY: keys.service,
  };
}

export default defineConfig({
  testDir: './e2e-local',
  testMatch: 'core-kb-export.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { baseURL, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' },
  webServer: {
    command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${PORT}`,
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: childEnv(),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
