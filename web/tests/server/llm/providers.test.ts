import { describe, it, expect } from 'vitest';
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
  it('无 key 或 LLM_MODE=mock 走 mock', () => {
    expect(providerFromEnv({}).name).toBe('mock');
    expect(providerFromEnv({ XAI_API_KEY: 'k', LLM_MODE: 'mock' }).name).toBe('mock');
    expect(providerFromEnv({ XAI_API_KEY: 'k', LLM: 'mock' }).name).not.toBe('mock');
    expect(providerFromEnv({ XAI_API_KEY: 'k' }).name).toBe('xai');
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
