/** T81-08：chromium。应用 38108，夹具 38158。密钥只进子进程。临时副本只给 status。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const APP = 'http://127.0.0.1:38108';
const FIX = 'http://127.0.0.1:38158';

// prettier-ignore
function localSupabase() {
  const src = readFileSync('D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG\\supabase\\config.toml', 'utf8');
  const toml = src.replace(/\n\[inbucket\][\s\S]*?(?=\n\[|\s*$)/, '\n');
  const root = join(tmpdir(), 't81-08-sbproj'), dest = join(root, 'supabase', 'config.toml');
  mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, toml);
  let raw = '';
  try { raw = execFileSync('cmd.exe', ['/d', '/s', '/c', 'npx supabase status -o env'], { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { throw new Error('supabase status failed'); }
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) { const match = /^([A-Z0-9_]+)="(.*)"$/.exec(line); if (match?.[1] && match[2] !== undefined) env[match[1]] = match[2]; }
  if (env.API_URL !== 'http://127.0.0.1:55321') throw new Error('SUPABASE_URL is not local 55321');
  if (!env.ANON_KEY || !env.SERVICE_ROLE_KEY) throw new Error('supabase status missing key names');
  return { url: env.API_URL, anon: env.ANON_KEY, service: env.SERVICE_ROLE_KEY };
}

const db = localSupabase();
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
