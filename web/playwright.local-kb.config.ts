import { execFileSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

/** T81-02。只 chromium。status 因 [inbucket] 失败时读正在跑的 Kong，不把值写进日志。 */
const PORT = 38102;
const ORIGIN = 'http://127.0.0.1:55321';
const baseURL = `http://127.0.0.1:${PORT}`;

process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers';

function parseEnv(text: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!match) continue;
    const value = match[2];
    map[match[1]] = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  return map;
}

function loadKeys(): { anon: string; service: string } {
  let anon = '';
  let service = '';
  try {
    const out = execFileSync('npx', ['--no-install', 'supabase', 'status', '-o', 'env'], {
      cwd: 'D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG',
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
    });
    const map = parseEnv(out);
    const url = new URL(map.API_URL || map.SUPABASE_URL || '');
    if (`${url.protocol}//${url.hostname}:${url.port}` !== ORIGIN) {
      throw new Error(`supabase origin ${url.hostname}:${url.port}`);
    }
    anon = map.ANON_KEY || map.SUPABASE_ANON_KEY || '';
    service = map.SERVICE_ROLE_KEY || map.SUPABASE_SERVICE_ROLE_KEY || '';
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('supabase origin')) throw error;
  }
  if (!anon || !service) {
    let yml = '';
    try {
      yml = execFileSync('docker', ['exec', 'supabase_kong_laoji', 'cat', '/home/kong/kong.yml'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      throw new Error('local supabase keys unread');
    }
    anon = yml.match(/sb_publishable_[A-Za-z0-9_-]+/)?.[0] ?? '';
    service = yml.match(/sb_secret_[A-Za-z0-9_-]+/)?.[0] ?? '';
  }
  if (!anon || !service) throw new Error('local supabase keys missing');
  return { anon, service };
}

const keys = loadKeys();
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
