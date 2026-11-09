/** T81-05：chromium。应用 38105，夹具 38151。密钥只进子进程。CLI 3 拒绝 [inbucket]，临时副本只给 status。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const APP = 'http://127.0.0.1:38105';
const FIX = 'http://127.0.0.1:38151';

// prettier-ignore
function localSupabase() {
  const src = readFileSync('D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG\\supabase\\config.toml', 'utf8');
  const toml = src.replace(/\n\[inbucket\][\s\S]*?(?=\n\[|\s*$)/, '\n');
  const root = join(tmpdir(), 't81-05-sbproj');
  const dest = join(root, 'supabase', 'config.toml');
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, toml);
  let raw = '';
  try {
    raw = execFileSync('cmd.exe', ['/d', '/s', '/c', 'npx supabase status -o env'], {
      cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error('supabase status failed');
  }
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)="(.*)"$/.exec(line);
    if (match?.[1] && match[2] !== undefined) env[match[1]] = match[2];
  }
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
  NEXT_PUBLIC_API_MOCKING: 'disabled', NEXT_TELEMETRY_DISABLED: '1',
  SUPABASE_URL: db.url, SUPABASE_ANON_KEY: db.anon, SUPABASE_SERVICE_ROLE_KEY: db.service,
  LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai', LLM_MODE: 'local-fixture',
  XAI_API_KEY: 'local-ask-fixture', XAI_BASE_URL: `${FIX}/v1`,
  HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '',
  NO_PROXY: '127.0.0.1,localhost',
  PLAYWRIGHT_BROWSERS_PATH: 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers',
});
process.env.SUPABASE_URL = db.url;
process.env.SUPABASE_ANON_KEY = db.anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = db.service;
process.env.T81_FIXTURE_ORIGIN = FIX;

// prettier-ignore
export default defineConfig({
  testDir: './e2e-local',
  testMatch: ['kb-search-ask.spec.ts', 'empty-error-states.spec.ts', 'organize-running.spec.ts'],
  fullyParallel: false,
  workers: 1, timeout: 180_000, expect: { timeout: 45_000 },
  use: { baseURL: APP, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' },
  webServer: [
    {
      command: 'node e2e-local/ask-fixture.mjs', url: `${FIX}/health`, timeout: 30_000,
      reuseExistingServer: false, env: { ...childEnv, FIXTURE_PORT: '38151' },
    },
    {
      command: 'node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 38105',
      url: `${APP}/login`, timeout: 180_000, reuseExistingServer: false, env: childEnv,
    },
  ],
  projects: [{
    name: 'chromium',
    use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
  }],
});
