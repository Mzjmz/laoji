/**
 * 隔离栈验收入口。只设 chromium。加载期调用 iso-guard，不读 `.env.local`。
 * GATE_ENV_FILE 必须指向隔离栈 `.env.gate`。本文件禁止在本卡运行。
 */
import { readFileSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { applyIsolatedGate, parseGateFile } from './e2e-local/isolated-env';
import {
  assertGateEnvFile,
  assertIsoEnvBag,
  assertIsoPort,
  assertIsoUrl,
  assertNoTrialDocker,
  ISO_FIXTURE_PORT,
  ISO_PROFILE_PORT,
  ISO_RUNBOOK_PORT,
  type IsoFlags,
} from './e2e-local/iso-guard';

const BROWSERS = 'D:\\codeSpace\\BigModel\\laoji\\.pw-browsers';
const PROCESS_KEYS = [
  'GATE_API_URL', 'SUPABASE_URL', 'API_URL', 'MAILPIT_URL', 'DB_URL', 'DB_PORT', 'INBUCKET_URL',
  'T81_FIXTURE_ORIGIN', 'ISO_APP_ORIGIN', 'ISO_FIXTURE_ORIGIN', 'GATE_DB_CONTAINER', 'ISOLATED_DB',
] as const;
type Profile = 'ask' | 'mvp' | 'ppt' | 'acc';

function profileOf(raw: string | undefined): Profile {
  const name = raw?.trim() ?? '';
  if (name === 'ask' || name === 'mvp' || name === 'ppt' || name === 'acc') return name;
  throw new Error('refuse profile');
}

function trimmed(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

const profile = profileOf(process.env.ISO_PROFILE);
const gateEnvFile = assertGateEnvFile(process.env.GATE_ENV_FILE ?? '');
const fileBag = parseGateFile(readFileSync(gateEnvFile, 'utf8'));
const flags: IsoFlags = { isolatedDb: process.env.ISOLATED_DB === '1' || fileBag.ISOLATED_DB === '1' };
assertIsoEnvBag(fileBag, flags, true);
const processBag: Record<string, string | undefined> = { GATE_ENV_FILE: gateEnvFile };
for (const key of PROCESS_KEYS) processBag[key] = trimmed(key);
assertIsoEnvBag(processBag, flags);

const gate = applyIsolatedGate();
assertIsoUrl(gate.apiUrl, 'gate', flags);
assertIsoUrl(gate.mailUrl, 'gate', flags);
if (gate.dbUrl) assertIsoUrl(gate.dbUrl, 'gate', flags);
if (gate.dbPort) assertIsoPort(gate.dbPort, 'gate', flags);
if (gate.dbContainer) assertNoTrialDocker(gate.dbContainer);

const appPort = profile === 'acc' ? ISO_RUNBOOK_PORT : ISO_PROFILE_PORT;
const appOrigin = `http://127.0.0.1:${appPort}`;
const fixtureOrigin = `http://127.0.0.1:${ISO_FIXTURE_PORT}`;
for (const port of [ISO_RUNBOOK_PORT, ISO_FIXTURE_PORT, ISO_PROFILE_PORT]) assertIsoPort(port, 'app', flags);
assertIsoUrl(appOrigin, 'app', flags);
process.env.ISO_APP_ORIGIN = appOrigin;
process.env.PLAYWRIGHT_BROWSERS_PATH = BROWSERS;
if (profile !== 'acc') {
  assertIsoUrl(fixtureOrigin, 'app', flags);
  process.env.ISO_FIXTURE_ORIGIN = fixtureOrigin;
  process.env.T81_FIXTURE_ORIGIN = fixtureOrigin;
  assertIsoUrl(process.env.T81_FIXTURE_ORIGIN, 'app', flags);
}
if (profile === 'mvp') process.env.T81_ACCOUNT_PREFIX = 't8108';

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'LLM_MODE') env[key] = value;
  }
  // prettier-ignore
  Object.assign(env, extra, {
    APP_ENV: 'dev', VERCEL_ENV: 'development', AUTH_USE_SUPABASE_OTP: 'true',
    NEXT_PUBLIC_API_MOCKING: 'disabled', NEXT_TELEMETRY_DISABLED: '1',
    SUPABASE_URL: gate.apiUrl, SUPABASE_ANON_KEY: gate.anon, SUPABASE_SERVICE_ROLE_KEY: gate.service,
    MAILPIT_URL: gate.mailUrl, LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai',
    HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', ALL_PROXY: '',
    NO_PROXY: '127.0.0.1,localhost', PLAYWRIGHT_BROWSERS_PATH: BROWSERS,
    ISO_APP_ORIGIN: appOrigin, ISO_FIXTURE_ORIGIN: fixtureOrigin,
  });
  return env;
}

function profileExtra(): Record<string, string> {
  const model = { XAI_BASE_URL: `${fixtureOrigin}/v1` };
  if (profile === 'ask') return { LLM_MODE: 'local-fixture', XAI_API_KEY: 'local-ask-fixture', ...model };
  if (profile === 'mvp') {
    // prettier-ignore
    return {
      LLM_MODE: 'local-fixture', PREP_REPO: 'supabase', PPT_REPO: 'supabase', T81_ACCOUNT_PREFIX: 't8108',
      XAI_API_KEY: 'local-mvp-fixture', ...model, OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '', LLM_BRIDGE_TOKEN: '',
    };
  }
  if (profile === 'ppt') {
    return { PPT_REPO: 'supabase', XAI_API_KEY: 't81-04-local-fixture', ...model, PPT_FIXTURE_PORT: String(ISO_FIXTURE_PORT) };
  }
  return {};
}

const viewport = { width: 1440, height: profile === 'ppt' ? 900 : 1000 };
const testMatch =
  profile === 'ask' ? ['kb-search-ask.spec.ts', 'empty-error-states.spec.ts']
  : profile === 'mvp' ? 'mvp-14-steps.spec.ts'
  : profile === 'ppt' ? 'reading-ppt-download.spec.ts'
  : ['acc-login.spec.ts', 'acc-knowledge.spec.ts'];
const timeout = profile === 'mvp' ? 600_000 : profile === 'ppt' ? 240_000 : 180_000;
const expectTimeout = profile === 'ask' ? 45_000 : profile === 'ppt' ? 30_000 : 20_000;
const nextCommand = `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${ISO_PROFILE_PORT}`;
const fixtureCommand = profile === 'ppt' ? 'node e2e-local/ppt-model-fixture.mjs' : 'node e2e-local/ask-fixture.mjs';
const webServer = profile === 'acc' ? undefined : (() => {
  assertNoTrialDocker(fixtureCommand);
  assertNoTrialDocker(nextCommand);
  const env = childEnv(profileExtra());
  const fixtureEnv: Record<string, string> = profile === 'ppt'
    ? { PPT_FIXTURE_PORT: String(ISO_FIXTURE_PORT) }
    : { ...env, FIXTURE_PORT: String(ISO_FIXTURE_PORT) };
  if (profile === 'mvp') {
    fixtureEnv.PLAN_FAIL_ONCE = '1';
    fixtureEnv.ORGANIZE_TITLE = 'T8108整理';
  }
  return [
    { command: fixtureCommand, url: `${fixtureOrigin}/health`, timeout: 30_000, reuseExistingServer: false, env: fixtureEnv },
    { command: nextCommand, url: `${appOrigin}/login`, timeout: profile === 'mvp' ? 240_000 : 180_000, reuseExistingServer: false, env },
  ];
})();

const chrome = { ...devices['Desktop Chrome'], viewport };
// prettier-ignore
export default defineConfig({
  testDir: './e2e-local', testMatch, fullyParallel: false, retries: 0, workers: 1,
  timeout, expect: { timeout: expectTimeout }, reporter: 'list',
  use: { baseURL: appOrigin, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block', viewport },
  ...(webServer ? { webServer } : {}),
  projects: [{ name: 'chromium', use: chrome }],
});
