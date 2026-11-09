import { defineConfig, devices } from '@playwright/test';
import { APP_ORIGIN, APP_PORT, FIXTURE_ORIGIN, FIXTURE_PORT } from './e2e-local/ports';

// prettier-ignore
function requireLocalSupabase() {
  let supabase: URL;
  try { supabase = new URL(process.env.SUPABASE_URL ?? ''); } catch { throw new Error('SUPABASE_URL missing'); }
  const localHost = supabase.hostname === '127.0.0.1' || supabase.hostname === 'localhost';
  if (!localHost || supabase.port !== '55321') throw new Error('SUPABASE_URL is not local 55321');
  if (!process.env.SUPABASE_ANON_KEY?.trim() || !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) throw new Error('local supabase key missing');
}
requireLocalSupabase();

const nextEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value === 'string' && key !== 'LLM_MODE') nextEnv[key] = value;
}
// prettier-ignore
Object.assign(nextEnv, {
  APP_ENV: 'dev', NEXT_PUBLIC_API_MOCKING: 'disabled', AUTH_USE_SUPABASE_OTP: 'true', PPT_REPO: 'supabase',
  LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai', XAI_API_KEY: 't81-04-local-fixture',
  XAI_BASE_URL: `${FIXTURE_ORIGIN}/v1`, PPT_FIXTURE_PORT: String(FIXTURE_PORT),
});

const viewport = { width: 1440, height: 900 };
// prettier-ignore
export default defineConfig({
  testDir: './e2e-local', fullyParallel: false, retries: 0, workers: 1,
  timeout: 240_000, expect: { timeout: 30_000 }, reporter: 'list',
  use: { baseURL: APP_ORIGIN, trace: 'off', serviceWorkers: 'block', viewport },
  webServer: [
    { command: 'node e2e-local/ppt-model-fixture.mjs', url: `${FIXTURE_ORIGIN}/health`, reuseExistingServer: false, timeout: 30_000, env: { PPT_FIXTURE_PORT: String(FIXTURE_PORT) } },
    { command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${APP_PORT}`, url: `${APP_ORIGIN}/login`, reuseExistingServer: false, timeout: 180_000, env: nextEnv },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport } }],
});
