/** T81-08：chromium。应用 38108，夹具 38158。密钥只进子进程。隔离门禁库，不读试用栈。 */
import { defineConfig, devices } from '@playwright/test';
import { applyIsolatedGate } from './e2e-local/isolated-env';

const APP = 'http://127.0.0.1:38108';
const FIX = 'http://127.0.0.1:38158';
const loaded = applyIsolatedGate();
const db = { url: loaded.apiUrl, anon: loaded.anon, service: loaded.service };
const childEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value === 'string') childEnv[key] = value;
}
// prettier-ignore
Object.assign(childEnv, {
  APP_ENV: 'dev', VERCEL_ENV: 'development', AUTH_USE_SUPABASE_OTP: 'true',
  PREP_REPO: 'supabase', PPT_REPO: 'supabase', NEXT_PUBLIC_API_MOCKING: 'disabled',
  NEXT_TELEMETRY_DISABLED: '1', T81_ACCOUNT_PREFIX: 't8108',
  SUPABASE_URL: db.url, SUPABASE_ANON_KEY: db.anon, SUPABASE_SERVICE_ROLE_KEY: db.service,
  LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai', LLM_MODE: 'local-fixture',
  XAI_API_KEY: 'local-mvp-fixture', XAI_BASE_URL: `${FIX}/v1`,
  OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '', LLM_BRIDGE_TOKEN: '',
  HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '',
  NO_PROXY: '127.0.0.1,localhost',
  PLAYWRIGHT_BROWSERS_PATH: 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers',
});
// prettier-ignore
Object.assign(process.env, { T81_ACCOUNT_PREFIX: 't8108', SUPABASE_URL: db.url, SUPABASE_ANON_KEY: db.anon, SUPABASE_SERVICE_ROLE_KEY: db.service });

const viewport = { width: 1440, height: 1000 };
// prettier-ignore
export default defineConfig({
  testDir: './e2e-local', testMatch: 'mvp-14-steps.spec.ts', fullyParallel: false,
  workers: 1, retries: 0, timeout: 600_000, expect: { timeout: 20_000 }, reporter: 'list',
  use: { baseURL: APP, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block', viewport },
  webServer: [
    {
      command: 'node e2e-local/ask-fixture.mjs', url: `${FIX}/health`, timeout: 30_000,
      reuseExistingServer: false,
      env: { ...childEnv, FIXTURE_PORT: '38158', PLAN_FAIL_ONCE: '1', ORGANIZE_TITLE: 'T8108整理' },
    },
    {
      command: 'node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 38108',
      url: `${APP}/login`, timeout: 240_000, reuseExistingServer: false, env: childEnv,
    },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport } }],
});
