import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDefault, isProductionEnv, selectOtpKind } from '@/server/auth/deps';
import { HttpError, handle } from '@/server/http/respond';
import type { Env } from '@/server/db/supabase';
import { clockForRequest } from '@/server/kb/clock';
import {
  embedderFaultFromEnv,
  releaseExpiredQuota,
  retrievalScoreFromRequest,
  withEmbedderFault,
} from '@/server/testConfig/hooks';

if (!('WebSocket' in globalThis)) vi.stubGlobal('WebSocket', class {});

const DB = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
};

afterEach(() => {
  vi.restoreAllMocks();
});

function expectRefused(env: Env): void {
  expect(isProductionEnv(env)).toBe(true);
  for (const run of [() => selectOtpKind(env), () => buildDefault(env)]) {
    let thrown: unknown;
    try {
      run();
      thrown = null;
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    const error = thrown as HttpError;
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.status).toBe(500);
    expect(error.message).not.toContain('service-role-key');
    expect(error.message).not.toContain('anon-key');
    expect(error.message).not.toContain('refusing');
  }
}

describe('auth deps production 保护', () => {
  it('NODE_ENV=production 且 VERCEL_ENV=preview 时不算生产，仍用 mock', async () => {
    const env = { APP_ENV: 'dev', NODE_ENV: 'production', VERCEL_ENV: 'preview' };
    expect(isProductionEnv(env)).toBe(false);
    expect(selectOtpKind(env)).toBe('mock');
    const deps = buildDefault(env);
    await expect(deps.otp.issue('person@example.com')).resolves.toBeUndefined();
    await expect(deps.otp.verify('person@example.com', '000000')).resolves.toBeNull();
  });

  it('VERCEL_ENV=production 时算生产，未开 OTP 或缺少库配置则 500，不回退 mock', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expectRefused({ VERCEL_ENV: 'production', NODE_ENV: 'test' });
    expectRefused({ VERCEL_ENV: 'production', ...DB });
    expectRefused({ VERCEL_ENV: 'production', AUTH_USE_SUPABASE_OTP: 'true' });
    const wrapped = handle(async () => {
      selectOtpKind({ VERCEL_ENV: 'production', ...DB });
      return new Response('nope');
    });
    const res = await wrapped(
      new Request('http://local/api/v1/auth/otp', { method: 'POST' }),
      undefined,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(body)).not.toContain('service-role-key');
    expect(JSON.stringify(body)).not.toContain('anon-key');
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('production_mock_otp_refused');
    expect(logged).not.toContain('service-role-key');
    expect(logged).not.toContain('anon-key');
  });

  it('APP_ENV=production 时算生产，未开 OTP 或缺少库配置则 500，不回退 mock', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expectRefused({ APP_ENV: 'production', NODE_ENV: 'development' });
    expectRefused({ APP_ENV: 'production', VERCEL_ENV: 'preview', NODE_ENV: 'development' });
    expectRefused({ APP_ENV: 'production', AUTH_USE_SUPABASE_OTP: '1', ...DB });
    expectRefused({ APP_ENV: 'production', AUTH_USE_SUPABASE_OTP: 'TRUE', ...DB });
    expectRefused({ APP_ENV: 'production', AUTH_USE_SUPABASE_OTP: 'true ', ...DB });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('production_mock_otp_refused');
    expect(logged).not.toContain('service-role-key');
    expect(logged).not.toContain('anon-key');
  });

  it('APP_ENV 正好为 dev 或 staging 时算非生产，NODE_ENV 不参与', async () => {
    const envs = [
      { APP_ENV: 'dev' },
      { APP_ENV: 'staging' },
      { APP_ENV: 'dev', NODE_ENV: 'production' },
      { APP_ENV: 'staging', NODE_ENV: 'development' },
      { APP_ENV: 'dev', VERCEL_ENV: 'preview' },
      { APP_ENV: 'dev', VERCEL_ENV: 'production ' },
      { APP_ENV: 'dev', app_env: 'production', NODE_ENV: 'production' },
      { APP_ENV: 'dev', NODE_ENV: 'development', AUTH_USE_SUPABASE_OTP: 'true' },
    ];
    for (const env of envs) {
      expect(isProductionEnv(env)).toBe(false);
      expect(selectOtpKind(env)).toBe('mock');
      const deps = buildDefault(env);
      await expect(deps.otp.issue('person@example.com')).resolves.toBeUndefined();
    }
  });

  it('APP_ENV 没设、空串或未知值（prod、Staging 等）一律按生产处理', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const env of [
      {},
      { NODE_ENV: 'development' },
      { NODE_ENV: 'test' },
      { VERCEL_ENV: 'preview' },
      { APP_ENV: '' },
      { APP_ENV: 'prod' },
      { APP_ENV: 'Staging' },
      { APP_ENV: 'DEV' },
      { APP_ENV: 'dev ' },
      { APP_ENV: 'development', NODE_ENV: 'development' },
    ]) {
      expectRefused(env);
    }
    expect(spy.mock.calls.flat().join('\n')).toContain('production_mock_otp_refused');
  });

  it('VERCEL_ENV=production 时即使 APP_ENV=dev 也算生产', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expectRefused({ VERCEL_ENV: 'production', APP_ENV: 'dev' });
    expectRefused({ VERCEL_ENV: 'production', APP_ENV: 'staging', NODE_ENV: 'development' });
  });
  it('VERCEL_ENV 或 APP_ENV 为 production 且 OTP 与库配置齐全时走 supabase', () => {
    for (const env of [
      { VERCEL_ENV: 'production', AUTH_USE_SUPABASE_OTP: 'true', ...DB },
      { APP_ENV: 'production', NODE_ENV: 'development', AUTH_USE_SUPABASE_OTP: 'true', ...DB },
    ]) {
      expect(isProductionEnv(env)).toBe(true);
      expect(selectOtpKind(env)).toBe('supabase');
      const deps = buildDefault(env);
      expect(deps.otp.issue).toBeTypeOf('function');
      expect(deps.store.termsVersion).toBeTypeOf('function');
    }
  });

  it('开发环境配了库但没开 OTP 时发信仍是 mock', async () => {
    const env = { APP_ENV: 'dev', NODE_ENV: 'development', VERCEL_ENV: 'preview', ...DB };
    expect(isProductionEnv(env)).toBe(false);
    expect(selectOtpKind(env)).toBe('mock');
    const deps = buildDefault(env);
    await expect(deps.otp.issue('person@example.com')).resolves.toBeUndefined();
  });
});

describe('staging 测试钩子在生产不可用', () => {
  const hooked = {
    TEST_HOOKS_ENABLED: 'true',
    TEST_HOOKS_SECRET: 's',
    MOCK_RETRIEVAL_SCORE: 'hybrid=0.34,vector=0.46',
    EMBEDDER: 'mock',
    MOCK_EMBEDDER_FAULT: 'error',
  };
  const headered = new Request('http://local/api/v1/search', {
    headers: {
      'x-test-now': '2020-01-01T00:00:00.000Z',
      'x-test-hooks-secret': 's',
      'x-test-retrieval-score': 'hybrid=0.10,vector=0.10',
    },
  });

  it('生产、未设、拼错或 VERCEL_ENV=production 时时钟、分数、向量故障和过期释放都不生效', async () => {
    let rpcCalls = 0;
    const client = {
      rpc: () => {
        rpcCalls += 1;
        return Promise.resolve({ data: 4, error: null });
      },
    };
    const prodLike = [
      { ...hooked, APP_ENV: 'production' },
      { ...hooked, VERCEL_ENV: 'production', APP_ENV: 'dev' },
      { ...hooked, APP_ENV: 'prod' },
      { ...hooked, APP_ENV: 'Staging' },
      { ...hooked },
    ];
    for (const env of prodLike) {
      const fixed = clockForRequest(headered, env, Date.parse('2020-01-01T00:00:00.000Z'));
      expect(Math.abs(fixed.now().getTime() - Date.now())).toBeLessThan(5_000);
      expect(retrievalScoreFromRequest(headered, env)).toBeNull();
      expect(embedderFaultFromEnv(env)).toBeNull();
      expect(await releaseExpiredQuota(env, client)).toEqual({
        ok: false,
        reason: 'hooks_inactive',
      });
      let embeds = 0;
      const wrapped = withEmbedderFault(
        {
          model: 'm',
          embed: async (texts: string[], scene: 'embedding') => {
            embeds += scene === 'embedding' ? texts.length : 0;
            return [[1]];
          },
        },
        env,
      );
      await expect(wrapped.embed(['q'], 'embedding')).resolves.toEqual([[1]]);
      expect(embeds).toBe(1);
    }
    expect(rpcCalls).toBe(0);
  });
});
