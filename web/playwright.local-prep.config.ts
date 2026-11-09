import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { applyIsolatedGate } from './e2e-local/isolated-env';

/** T81-03。只 chromium。应用 34103，夹具 34104。不改共享 Playwright 配置。 */
const APP = 34103;
const FIX = 34104;
const loaded = applyIsolatedGate();
const keys = {
  url: loaded.apiUrl,
  anon: loaded.anon,
  service: loaded.service,
};
const ALLOW = [...new Set([APP, FIX, loaded.apiPort, loaded.mailPort, loaded.dbPort])]
  .filter((port) => port > 0)
  .join(',');
// prettier-ignore
function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  return { ...env, ...extra };
}

const parsed = new URL(keys.url);
process.env.SUPABASE_URL = parsed.origin;
process.env.SUPABASE_ANON_KEY = keys.anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = keys.service;
process.env.PREP_FIXTURE_PORT = String(FIX);
process.env.APP_ENV = 'dev';
const guard = path.join(process.cwd(), 'e2e-local', 'prep-net-guard.cjs').replaceAll('\\', '/');
// prettier-ignore
const shared = childEnv({
  APP_ENV: 'dev', AUTH_USE_SUPABASE_OTP: 'true', PREP_REPO: 'supabase', SUPABASE_URL: parsed.origin,
  SUPABASE_ANON_KEY: keys.anon, SUPABASE_SERVICE_ROLE_KEY: keys.service, LLM_PROVIDER: 'xai',
  EMBEDDING_PROVIDER: 'mock', LLM_MODE: '', XAI_API_KEY: 'local-fixture-not-a-key',
  XAI_BASE_URL: `http://127.0.0.1:${FIX}/v1`, NEXT_PUBLIC_API_MOCKING: '', NEXT_PUBLIC_API_BASE: '/api/v1',
  NEXT_TELEMETRY_DISABLED: '1', PREP_FIXTURE_PORT: String(FIX), PREP_ALLOW_PORTS: ALLOW,
  PREP_STATUS_NOTE: process.env.PREP_STATUS_NOTE ?? '',
});

// prettier-ignore
export default defineConfig({
  testDir: './e2e-local', testMatch: ['prep-persistent.spec.ts', 'prep-questions-retry.spec.ts', 'prep-resume-delete.spec.ts'], fullyParallel: false,
  forbidOnly: !!process.env.CI, retries: 0, workers: 1, timeout: 180_000, expect: { timeout: 20_000 },
  reporter: 'list', outputDir: './test-results/t81-03',
  use: { baseURL: `http://127.0.0.1:${APP}`, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' },
  webServer: [
    { command: 'node e2e-local/prep-model-fixture.mjs', url: `http://127.0.0.1:${FIX}/health`, reuseExistingServer: false, timeout: 30_000, env: { ...shared, NODE_OPTIONS: '' } },
    { command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${APP}`, url: `http://127.0.0.1:${APP}`, reuseExistingServer: false, timeout: 240_000, env: { ...shared, NODE_OPTIONS: `--require ${guard}` } },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] } } }],
});
