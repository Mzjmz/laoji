import { describe, it, expect, vi } from 'vitest';
import { MockProvider, XaiProvider, providerFromEnv } from '../../../src/server/llm/providers.js';
import { faultFromEnv } from '../../../src/server/llm/testHooks.js';
import { UpstreamError } from '../../../src/server/llm/types.js';

const msgs = [{ role: 'user' as const, content: 'hello' }];
const req = (signal = new AbortController().signal) => ({
  model: 'grok-4.3' as const,
  reasoning: 'low' as const,
  messages: msgs,
  max_tokens: 10,
  scene: 'qa' as const,
  signal,
});

describe('MockProvider 故障序列', () => {
  it('按顺序注入 5xx / malformed，用完后正常', async () => {
    const p = new MockProvider({ faults: ['5xx', 'malformed'], usage: { tokens_in: 7 } });
    await expect(p.chat(req())).rejects.toBeInstanceOf(UpstreamError);
    expect((await p.chat(req())).content).toBe('{not json');
    const ok = await p.chat(req());
    expect(JSON.parse(ok.content)).toMatchObject({ mock: true, scene: 'qa' });
    expect(ok.usage.tokens_in).toBe(7);
    expect(p.calls).toHaveLength(3);
  });
  it('timeout 故障在 abort 时以 timeout 结束', async () => {
    const ac = new AbortController();
    const pending = new MockProvider({ faults: ['timeout'] }).chat(req(ac.signal));
    ac.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'timeout' });
  });
  it('流式输出 delta 后以 done 结束', async () => {
    const chunks = [];
    for await (const c of new MockProvider().stream(req())) chunks.push(c.type);
    expect(chunks.at(-1)).toBe('done');
    expect(chunks.filter((t) => t === 'delta').length).toBeGreaterThan(0);
  });
});

describe('测试钩子 faultFromEnv', () => {
  it('生产或非白名单环境一律不注入（即便 TEST_HOOKS_ENABLED=true）', () => {
    const prodLike = [
      {},
      { APP_ENV: 'prod' },
      { APP_ENV: 'production' },
      { APP_ENV: 'Staging' },
      { APP_ENV: 'staging', VERCEL_ENV: 'production' },
      { APP_ENV: 'dev', VERCEL_ENV: 'production' },
    ];
    for (const e of prodLike)
      expect(
        faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx', ...e }),
      ).toBeNull();
    expect(
      faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx', APP_ENV: 'dev' }),
    ).toBe('5xx');
  });
  it('按 scene 限定；旧别名 error/bad_json 不再生效', () => {
    const env = {
      TEST_HOOKS_ENABLED: 'true',
      APP_ENV: 'staging',
      MOCK_LLM_FAULT: 'job_match:malformed',
    };
    expect(faultFromEnv('job_match', env)).toBe('malformed');
    expect(faultFromEnv('qa', env)).toBeNull();
    expect(
      faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'staging', MOCK_LLM_FAULT: '5xx' }),
    ).toBe('5xx');
    expect(
      faultFromEnv('qa', {
        TEST_HOOKS_ENABLED: 'true',
        APP_ENV: 'staging',
        MOCK_LLM_FAULT: 'error',
      }),
    ).toBeNull();
    expect(
      faultFromEnv('qa', {
        TEST_HOOKS_ENABLED: 'true',
        APP_ENV: 'staging',
        MOCK_LLM_FAULT: 'bad_json',
      }),
    ).toBeNull();
    expect(
      faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'false', MOCK_LLM_FAULT: 'timeout' }),
    ).toBeNull();
  });
});

describe('provider 选择与密钥', () => {
  it('生产缺 XAI_API_KEY 时抛错，日志不含密钥', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const probe = 'probe-not-a-key';
    const prod = [
      {},
      { APP_ENV: 'prod' },
      { APP_ENV: 'production' },
      { APP_ENV: '' },
      { APP_ENV: 'Staging' },
      { APP_ENV: 'prod', LLM_MODE: 'mock' },
      { APP_ENV: 'prod', XAI_API_KEY: '   ' },
      { APP_ENV: 'dev', VERCEL_ENV: 'production' },
      { NODE_ENV: 'production' },
      { APP_ENV: 'prod', NODE_ENV: 'test', UNRELATED: probe },
    ];
    for (const env of prod) {
      expect(() => providerFromEnv(env)).toThrow(/^生产环境必须设置 XAI_API_KEY$/);
    }
    expect(log).toHaveBeenCalledTimes(prod.length);
    for (const call of log.mock.calls) {
      const line = String(call[0]);
      expect(line).toContain('xai_api_key_missing');
      expect(line).not.toContain(probe);
      expect(line).not.toContain('XAI_API_KEY');
      expect(line).not.toMatch(/Bearer /);
    }
    log.mockRestore();
  });
  it('生产有 XAI_API_KEY 时用 XaiProvider', () => {
    const prodKey = { XAI_API_KEY: 'k' };
    expect(providerFromEnv({ APP_ENV: 'prod', ...prodKey })).toBeInstanceOf(XaiProvider);
    expect(providerFromEnv({ APP_ENV: 'prod', ...prodKey }).name).toBe('xai');
    expect(providerFromEnv({ APP_ENV: 'production', ...prodKey }).name).toBe('xai');
    expect(providerFromEnv(prodKey).name).toBe('xai');
    expect(providerFromEnv({ APP_ENV: 'prod', ...prodKey, LLM: 'mock' }).name).toBe('xai');
  });
  it('dev 无 key 或 LLM_MODE=mock 走 MockProvider', () => {
    expect(providerFromEnv({ APP_ENV: 'dev' })).toBeInstanceOf(MockProvider);
    expect(providerFromEnv({ APP_ENV: 'dev' }).name).toBe('mock');
    expect(providerFromEnv({ APP_ENV: 'staging' }).name).toBe('mock');
    expect(providerFromEnv({ APP_ENV: 'dev', NODE_ENV: 'production' }).name).toBe('mock');
    expect(providerFromEnv({ APP_ENV: 'dev', LLM_MODE: 'mock' }).name).toBe('mock');
    expect(providerFromEnv({ APP_ENV: 'dev', XAI_API_KEY: 'k', LLM_MODE: 'mock' }).name).toBe(
      'mock',
    );
    expect(providerFromEnv({ APP_ENV: 'prod', XAI_API_KEY: 'k', LLM_MODE: 'mock' }).name).toBe(
      'mock',
    );
  });
  it('XaiProvider 发 OpenAI 兼容请求，错误信息不含密钥（假 fetch，不出网）', async () => {
    let captured: { url: string; body: string } | undefined;
    const fakeFetch: typeof fetch = async (url, init) => {
      captured = { url: String(url), body: typeof init?.body === 'string' ? init.body : '' };
      return new Response('oops', { status: 503 });
    };
    const p = new XaiProvider('sk-SECRET', 'https://example.invalid/v1', fakeFetch);
    const e = await p.chat({ ...req(), model: 'grok-4.7' }).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: '5xx' });
    expect(String(e instanceof Error ? e.message : '')).not.toContain('SECRET');
    expect(captured?.url).toBe('https://example.invalid/v1/chat/completions');
    expect(JSON.parse(captured?.body ?? '{}')).toMatchObject({
      model: 'grok-4.7',
      reasoning_effort: 'low',
      max_tokens: 10,
    });
  });
});
