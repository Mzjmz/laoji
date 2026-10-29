import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { server } from '@/mocks/node';
import { resetMockState } from '@/mocks/handlers';

// 默认套件忽略进程里的 SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY。
// 这些变量一留下，单测会改走真客户端，MSW 会拦住 rate_limit_hit。
// tests/db 不在此列：本文件加载时就把原来的值放回去，gate() 在用例文件顶层仍读得到。
const SUPABASE_ENV_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const;

type SupabaseEnvKey = (typeof SUPABASE_ENV_KEYS)[number];

const SUPABASE_ENV_STASH = Symbol.for('laoji.vitest.supabaseEnv');

type SupabaseEnvStash = Partial<Record<SupabaseEnvKey, string>>;

function supabaseEnvStash(): SupabaseEnvStash {
  const host = globalThis as typeof globalThis & { [SUPABASE_ENV_STASH]?: SupabaseEnvStash };
  let saved = host[SUPABASE_ENV_STASH];
  if (!saved) {
    saved = {};
    for (const key of SUPABASE_ENV_KEYS) {
      const value = process.env[key];
      if (value !== undefined) saved[key] = value;
    }
    host[SUPABASE_ENV_STASH] = saved;
  }
  return saved;
}

function testFilePath(): string {
  return (expect.getState().testPath ?? '').replaceAll('\\', '/');
}

function applySupabaseEnv(file: string): void {
  const saved = supabaseEnvStash();
  const keep = file.includes('/tests/db/');
  for (const key of SUPABASE_ENV_KEYS) {
    if (!keep) {
      delete process.env[key];
      continue;
    }
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

applySupabaseEnv(testFilePath());

const realFetch = globalThis.fetch;
beforeAll(() => {
  // tests/db 要打本机 Supabase。MSW 会把未登记的请求当成错误。
  const file = testFilePath();
  applySupabaseEnv(file);
  if (file.includes('/tests/db/')) return;
  server.listen({ onUnhandledRequest: 'error' });
  // client 用相对路径 /api/v1，node 下补 origin
  const patched = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    patched(
      typeof input === 'string' && input.startsWith('/') ? 'http://localhost' + input : input,
      init,
    )) as typeof fetch;
});
afterEach(() => {
  server.resetHandlers();
  resetMockState();
});
afterAll(() => {
  server.close();
  globalThis.fetch = realFetch;
});
