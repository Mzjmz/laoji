import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
// Node 20 无原生 WebSocket（supabase realtime 构造时检查）；生产 Vercel 用 Node 22 有原生实现。
if (!('WebSocket' in globalThis)) vi.stubGlobal('WebSocket', class {});
import { getServiceClient, getUserClient } from '@/server/db/supabase';

const env = {
  SUPABASE_URL: 'http://localhost:54321',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
};

describe('server/db/supabase', () => {
  it('缺环境变量时只报键名', () => {
    expect(() => getServiceClient({ SUPABASE_URL: 'http://x' })).toThrow(
      'SUPABASE_SERVICE_ROLE_KEY',
    );
    expect(() => getUserClient(new Request('http://x'), { SUPABASE_URL: 'http://x' })).toThrow(
      'SUPABASE_ANON_KEY',
    );
  });
  it('两种客户端均可创建（不发网络请求）', () => {
    expect(getServiceClient(env).from).toBeTypeOf('function');
    const req = new Request('http://x', {
      headers: { authorization: 'Bearer tok', cookie: 'a=b' },
    });
    expect(getUserClient(req, env).from).toBeTypeOf('function');
  });
});
