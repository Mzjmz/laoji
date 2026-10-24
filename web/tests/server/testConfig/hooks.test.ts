import { describe, expect, it } from 'vitest';
import {
  EMBEDDER_SLOW_MS,
  applyEmbedderFault,
  embedderFaultFromEnv,
  parseRetrievalScore,
  releaseExpiredQuota,
  retrievalScoreFromRequest,
  withEmbedderFault,
} from '../../../src/server/testConfig/hooks.js';

const SECRET = 's3cret-for-tests';
const ENV = {
  TEST_HOOKS_ENABLED: 'true',
  TEST_HOOKS_SECRET: SECRET,
  APP_ENV: 'dev',
  MOCK_RETRIEVAL_SCORE: 'hybrid=0.34,vector=0.46',
  EMBEDDER: 'mock',
  MOCK_EMBEDDER_FAULT: 'error',
};

function req(headers: Record<string, string> = {}) {
  return new Request('http://local/search', { headers });
}

describe('钩子 5 MOCK_RETRIEVAL_SCORE', () => {
  it('解析两项分数；越界、缺项、重复为 null', () => {
    expect(parseRetrievalScore('hybrid=0.34,vector=0.46')).toEqual({ hybrid: 0.34, vector: 0.46 });
    expect(parseRetrievalScore(' vector=1, hybrid=0 ')).toEqual({ hybrid: 0, vector: 1 });
    expect(parseRetrievalScore('hybrid=0.34')).toBeNull();
    expect(parseRetrievalScore('hybrid=1.1,vector=0.2')).toBeNull();
    expect(parseRetrievalScore('hybrid=0.2,vector=0.2,hybrid=0.3')).toBeNull();
    expect(parseRetrievalScore('kw=0.2,vector=0.2')).toBeNull();
  });

  it('环境变量生效；带密钥的头优先；头非法不回落；生产为 null', () => {
    expect(retrievalScoreFromRequest(req(), ENV)).toEqual({ hybrid: 0.34, vector: 0.46 });
    expect(
      retrievalScoreFromRequest(
        req({ 'X-Test-Retrieval-Score': 'hybrid=0.10,vector=0.20', 'X-Test-Hooks-Secret': SECRET }),
        ENV,
      ),
    ).toEqual({ hybrid: 0.1, vector: 0.2 });
    expect(
      retrievalScoreFromRequest(
        req({ 'X-Test-Retrieval-Score': 'nope', 'X-Test-Hooks-Secret': SECRET }),
        ENV,
      ),
    ).toBeNull();
    expect(
      retrievalScoreFromRequest(
        req({ 'X-Test-Retrieval-Score': 'hybrid=0.10,vector=0.20', 'X-Test-Hooks-Secret': 'nope' }),
        ENV,
      ),
    ).toEqual({ hybrid: 0.34, vector: 0.46 });
    for (const env of [
      { ...ENV, APP_ENV: 'production' },
      { ...ENV, VERCEL_ENV: 'production' },
      { ...ENV, TEST_HOOKS_ENABLED: 'false' },
      { ...ENV, APP_ENV: undefined },
    ]) {
      expect(retrievalScoreFromRequest(req({ 'X-Test-Hooks-Secret': SECRET }), env)).toBeNull();
    }
  });
});

describe('钩子 4 embedding 故障注入', () => {
  it('只在 EMBEDDER=mock 且钩子开启时认 timeout|error|slow', () => {
    expect(embedderFaultFromEnv(ENV)).toBe('error');
    expect(embedderFaultFromEnv({ ...ENV, MOCK_EMBEDDER_FAULT: 'timeout' })).toBe('timeout');
    expect(embedderFaultFromEnv({ ...ENV, MOCK_EMBEDDER_FAULT: 'slow' })).toBe('slow');
    expect(embedderFaultFromEnv({ ...ENV, MOCK_EMBEDDER_FAULT: '5xx' })).toBeNull();
    expect(embedderFaultFromEnv({ ...ENV, EMBEDDER: 'xai' })).toBeNull();
    expect(
      embedderFaultFromEnv({
        ...ENV,
        MOCK_LLM_FAULT: 'embedding:timeout',
        MOCK_EMBEDDER_FAULT: undefined,
      }),
    ).toBeNull();
    expect(embedderFaultFromEnv({ ...ENV, APP_ENV: 'production' })).toBeNull();
    expect(embedderFaultFromEnv({ ...ENV, TEST_HOOKS_ENABLED: 'false' })).toBeNull();
  });

  it('error / timeout 立即失败且不调用 inner；slow 先等待再失败', async () => {
    const inner = {
      model: 'xai:v1@1024',
      embed: async (texts: string[], scene: 'embedding') =>
        scene === 'embedding' ? texts.map(() => [1]) : [],
    };
    let calls = 0;
    const wrapped = withEmbedderFault(
      {
        ...inner,
        embed: async (texts: string[], scene: 'embedding') => {
          calls += 1;
          return inner.embed(texts, scene);
        },
      },
      ENV,
    );
    await expect(wrapped.embed(['a'], 'embedding')).rejects.toMatchObject({
      code: 'error',
      message: 'embed unavailable',
    });
    expect(calls).toBe(0);

    await expect(applyEmbedderFault('timeout')).rejects.toMatchObject({ code: 'timeout' });
    const ac = new AbortController();
    const hanging = applyEmbedderFault('timeout', { signal: ac.signal });
    ac.abort();
    await expect(hanging).rejects.toMatchObject({ code: 'timeout' });

    let slept = -1;
    await expect(
      applyEmbedderFault('slow', {
        sleep: async (ms) => {
          slept = ms;
        },
      }),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(slept).toBe(EMBEDDER_SLOW_MS);
    await expect(applyEmbedderFault(null)).resolves.toBeUndefined();
  });
});

describe('service_role quota_release_expired', () => {
  it('钩子开启时以空参数调用并返回整数', async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const client = {
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return Promise.resolve({ data: 3, error: null });
      },
    };
    expect(await releaseExpiredQuota(ENV, client)).toEqual({ ok: true, released: 3 });
    expect(calls).toEqual([{ fn: 'quota_release_expired', args: {} }]);
    const asString = {
      rpc: () => Promise.resolve({ data: '2', error: null }),
    };
    expect(await releaseExpiredQuota(ENV, asString)).toEqual({ ok: true, released: 2 });
  });

  it('生产、未开钩子、缺 client、上游失败都不释放', async () => {
    let calls = 0;
    const client = {
      rpc: () => {
        calls += 1;
        return Promise.resolve({ data: 1, error: null });
      },
    };
    for (const env of [
      { ...ENV, APP_ENV: 'production' },
      { ...ENV, VERCEL_ENV: 'production', APP_ENV: 'staging' },
      { ...ENV, APP_ENV: 'Staging' },
      { ...ENV, APP_ENV: undefined },
      { ...ENV, TEST_HOOKS_ENABLED: 'false' },
    ]) {
      expect(await releaseExpiredQuota(env, client)).toEqual({
        ok: false,
        reason: 'hooks_inactive',
      });
    }
    expect(calls).toBe(0);
    expect(await releaseExpiredQuota(ENV, null)).toEqual({ ok: false, reason: 'no_service_role' });
    const bad = {
      rpc: () => Promise.resolve({ data: null, error: { message: 'secret row user@example.com' } }),
    };
    const failed = await releaseExpiredQuota(ENV, bad);
    expect(failed).toEqual({ ok: false, reason: 'rpc_error' });
    expect(JSON.stringify(failed)).not.toContain('example.com');
    const weird = { rpc: () => Promise.resolve({ data: 1.5, error: null }) };
    expect(await releaseExpiredQuota(ENV, weird)).toEqual({ ok: false, reason: 'rpc_error' });
  });
});
