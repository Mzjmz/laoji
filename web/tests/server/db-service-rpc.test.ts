import { afterEach, describe, expect, it, vi } from 'vitest';
import { getServiceRpcClient, setServiceClient } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';

afterEach(() => {
  setServiceClient(null);
  vi.restoreAllMocks();
});

const full = { SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' };

describe('getServiceRpcClient', () => {
  it('有注入时优先用注入的客户端（即使配了环境变量）', () => {
    const fake = { rpc: async () => ({ data: null, error: null }) };
    setServiceClient(fake);
    expect(getServiceRpcClient(full)).toBe(fake);
  });

  it('无注入、配了环境变量时返回真客户端包装', () => {
    expect(getServiceRpcClient(full)?.rpc).toBeTypeOf('function');
  });

  it('开发/测试环境都没有时返回 null（限流退回内存）', () => {
    expect(getServiceRpcClient({})).toBeNull();
    expect(getServiceRpcClient({ APP_ENV: 'staging' })).toBeNull();
  });

  it('production 拿不到客户端时抛 INTERNAL_ERROR 并写日志', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const env of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }]) {
      let err: unknown;
      try {
        getServiceRpcClient(env);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).code).toBe('INTERNAL_ERROR');
    }
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[0][0])).toContain('service_rpc_client_missing');
  });
});
