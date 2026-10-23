import { afterAll, afterEach, beforeAll } from 'vitest';
import { server } from '@/mocks/node';
import { resetMockState } from '@/mocks/handlers';
const realFetch = globalThis.fetch;
beforeAll(() => {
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
