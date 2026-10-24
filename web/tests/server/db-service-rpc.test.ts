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

  it('非生产白名单（APP_ENV=staging/dev 且 VERCEL_ENV 不是 production）拿不到客户端时返回 null（限流退回内存）', () => {
    expect(getServiceRpcClient({ APP_ENV: 'staging' })).toBeNull();
    expect(getServiceRpcClient({ APP_ENV: 'dev' })).toBeNull();
    expect(getServiceRpcClient({ APP_ENV: 'staging', VERCEL_ENV: 'preview' })).toBeNull();
    expect(getServiceRpcClient({ APP_ENV: 'dev', VERCEL_ENV: 'preview' })).toBeNull();
  });

  it('生产或白名单外（未设、prod、production、Staging、VERCEL_ENV=production）拿不到客户端时抛 INTERNAL_ERROR 并写日志', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = 'super-secret-service-role';
    const envs = [
      {},
      { APP_ENV: '' },
      { APP_ENV: 'prod' },
      { APP_ENV: 'production' },
      { APP_ENV: 'Staging' },
      { VERCEL_ENV: 'production' },
      { APP_ENV: 'staging', VERCEL_ENV: 'production' },
      { APP_ENV: 'dev', VERCEL_ENV: 'production' },
      { APP_ENV: 'production', SUPABASE_SERVICE_ROLE_KEY: secret },
    ];
    for (const env of envs) {
      let err: unknown;
      try {
        getServiceRpcClient(env);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(HttpError);
      const http = err as HttpError;
      expect(http.code).toBe('INTERNAL_ERROR');
      expect(http.status).toBe(500);
    }
    expect(log).toHaveBeenCalledTimes(envs.length);
    for (const call of log.mock.calls) {
      const line = String(call[0]);
      expect(line).toContain('service_rpc_client_missing');
      expect(line).not.toContain(secret);
      expect(line).not.toContain('SUPABASE');
    }
  });
});
