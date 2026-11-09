import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/** T81-03。只 chromium。应用 34103，夹具 34104。不改共享 Playwright 配置。 */
const APP = 34103;
const FIX = 34104;
const SCFG = 'D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG';
const ALLOW = '34103,34104,55321,55322,55324';

// prettier-ignore
function unquote(v: string): string {
  const t = v.trim();
  return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1) : t;
}
// prettier-ignore
function parseEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = /^(?:export\s+)?([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = unquote(m[2]);
  }
  return env;
}
// prettier-ignore
function mint(secret: string, iss: string, role: string): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ iss, role, iat: 1_700_000_000, exp: 1_983_812_996 })).toString('base64url');
  const d = `${h}.${p}`;
  return `${d}.${createHmac('sha256', secret).update(d).digest('base64url')}`;
}
// prettier-ignore
function sanitize(text: string): string {
  const line = text.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).map((l) => l.replace(/[A-Za-z0-9+/=_-]{20,}/g, '#')).find((l) => /inbucket|error|status/i.test(l));
  return (line ?? 'supabase status failed').slice(0, 180);
}
/** status -o env 失败时用本机 auth 容器签发 anon / service_role。材料不写日志。 */
// prettier-ignore
function localKeys(): { url: string; anon: string; service: string } {
  try {
    const env = parseEnv(execFileSync('npx', ['supabase', 'status', '-o', 'env'], { cwd: SCFG, encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'pipe'] }));
    const url = env.API_URL || env.SUPABASE_URL || '';
    const anon = env.ANON_KEY || env.SUPABASE_ANON_KEY || '';
    const service = env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (url && anon && service) return { url, anon, service };
    process.env.PREP_STATUS_NOTE = 'supabase status missing API_URL or key names';
  } catch (e) {
    const err = e as { stderr?: Buffer | string; status?: number };
    const text = typeof err.stderr === 'string' ? err.stderr : (err.stderr?.toString('utf8') ?? '');
    process.env.PREP_STATUS_NOTE = sanitize(text || `supabase status exit ${err.status ?? 1}`);
  }
  const env = parseEnv(execFileSync('docker', ['inspect', 'supabase_auth_laoji', '--format', '{{range .Config.Env}}{{println .}}{{end}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  if (!env.GOTRUE_JWT_SECRET || !env.GOTRUE_JWT_ISSUER) throw new Error('local jwt names missing');
  return { url: 'http://127.0.0.1:55321', anon: mint(env.GOTRUE_JWT_SECRET, env.GOTRUE_JWT_ISSUER, 'anon'), service: mint(env.GOTRUE_JWT_SECRET, env.GOTRUE_JWT_ISSUER, 'service_role') };
}
// prettier-ignore
function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  return { ...env, ...extra };
}

const keys = localKeys();
const parsed = new URL(keys.url);
if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55321') throw new Error('not local 55321');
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
