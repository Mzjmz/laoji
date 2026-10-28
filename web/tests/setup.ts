import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { server } from '@/mocks/node';
import { resetMockState } from '@/mocks/handlers';
const realFetch = globalThis.fetch;
beforeAll(() => {
  // tests/db 要打本机 Supabase。MSW 会把未登记的请求当成错误。
  const file = (expect.getState().testPath ?? '').replaceAll('\\', '/');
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
