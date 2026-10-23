import { describe, it, expect } from 'vitest';
import {
  LLMGateway,
  MockProvider,
  ConfigProvider,
  StaticConfigSource,
  InMemoryLogWriter,
  InMemoryEventWriter,
  PgLogWriter,
  LLMError,
  calcCost,
  DEFAULT_PRICES,
  enforceReasoning,
  providerFromEnv,
  faultFromEnv,
  XaiProvider,
  buildConfig,
  type MockFault,
} from '../../../src/server/llm/index.js';

const msgs = [{ role: 'user' as const, content: 'hello' }];
function setup(
  opts: {
    faults?: MockFault[];
    cfg?: Record<string, unknown>;
    env?: Record<string, string>;
    timeout?: number;
  } = {},
) {
  const provider = new MockProvider({
    faults: opts.faults,
    usage: { tokens_in: 1000, tokens_out: 500 },
  });
  const src = new StaticConfigSource(opts.cfg ?? {});
  const log = new InMemoryLogWriter();
  const sleeps: number[] = [];
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(src, 0),
    log,
    env: opts.env ?? {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    timeoutMsOverride: opts.timeout,
  });
  return { gw, provider, log, src, sleeps };
}

describe('reasoning low 强制', () => {
  it('grok-4.7 即使请求 high 也发 low', async () => {
    const { gw, provider, log } = setup();
    await gw.chat({ scene: 'job_analyze', messages: msgs, reasoning: 'high' });
    expect(provider.calls[0]!.model).toBe('grok-4.7');
    expect(provider.calls[0]!.reasoning).toBe('low');
    expect(log.rows[0]!.reasoning).toBe('low');
  });
  it('enforceReasoning', () => {
    expect(enforceReasoning('grok-4.7', 'medium')).toBe('low');
    expect(enforceReasoning('grok-4.3')).toBe('low');
  });
  it('配置把场景改到 4.7 时同样强制 low', async () => {
    const { gw, provider } = setup({ cfg: { model_routes: { qa: { model: 'grok-4.7' } } } });
    await gw.chat({ scene: 'qa', messages: msgs, reasoning: 'high' });
    expect(provider.calls[0]!).toMatchObject({ model: 'grok-4.7', reasoning: 'low' });
  });
});

describe('路由', () => {
  it('默认路由', async () => {
    const { gw, provider } = setup();
    for (const s of ['job_analyze', 'job_questions', 'ppt_outline', 'ppt_content'] as const)
      await gw.chat({ scene: s, messages: msgs });
    for (const s of ['qa', 'organize', 'job_match', 'job_plan'] as const)
      await gw.chat({ scene: s, messages: msgs });
    expect(provider.calls.map((c) => c.model)).toEqual([
      ...Array(4).fill('grok-4.7'),
      ...Array(4).fill('grok-4.3'),
    ]);
  });
  it('system_config.model_routes 覆盖，且 TTL 过后生效', async () => {
    let t = 0;
    const src = new StaticConfigSource({});
    const cp = new ConfigProvider(src, 60_000, () => t);
    const provider = new MockProvider();
    const gw = new LLMGateway({ provider, config: cp, log: new InMemoryLogWriter(), env: {} });
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    src.values = { model_routes: { job_analyze: { model: 'grok-4.3', max_tokens: 1234 } } };
    t = 59_000;
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    t = 60_001;
    await gw.chat({ scene: 'job_analyze', messages: msgs });
    expect(provider.calls.map((c) => c.model)).toEqual(['grok-4.7', 'grok-4.7', 'grok-4.3']);
    expect(provider.calls[2]!.max_tokens).toBe(1234);
  });
  it('TTL 上限被钳到 60s', async () => {
    let t = 0;
    const src = new StaticConfigSource({ circuit_enabled: false });
    const cp = new ConfigProvider(src, 10 * 60_000, () => t);
    await cp.get();
    src.values = { circuit_enabled: true };
    t = 60_000;
    expect((await cp.get()).circuit_enabled).toBe(true);
  });
});

describe('重试与降级', () => {
  it('4.3 5xx 一次后成功（含退避）', async () => {
    const { gw, log, sleeps } = setup({ faults: ['5xx'] });
    const r = await gw.chat({ scene: 'qa', messages: msgs });
    expect(r.attempts).toBe(2);
    expect(r.model).toBe('grok-4.3');
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThan(0);
    expect(log.rows.map((x) => x.ok)).toEqual([false, true]);
  });
  it('4.7 首败降级 4.3 成功', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    const r = await gw.chat({ scene: 'job_analyze', messages: msgs, step: 1 });
    expect(r.model).toBe('grok-4.3');
    expect(log.rows.map((x) => [x.model, x.ok, x.scene, x.step])).toEqual([
      ['grok-4.7', false, 'job_analyze', 1],
      ['grok-4.3', true, 'job_analyze', 1],
    ]);
  });
  it('4.7 重试用尽：4.7→4.3→4.3，返回 AI_UPSTREAM_ERROR 502', async () => {
    const { gw, provider } = setup({ faults: ['5xx', '5xx', '5xx'] });
    const e = await gw.chat({ scene: 'ppt_outline', messages: msgs }).catch((x) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e.code).toBe('AI_UPSTREAM_ERROR');
    expect(e.httpStatus).toBe(502);
    expect(provider.calls.map((c) => c.model)).toEqual(['grok-4.7', 'grok-4.3', 'grok-4.3']);
  });
  it('重试上限可配置', async () => {
    const { gw, provider } = setup({ faults: ['5xx', '5xx', '5xx'], cfg: { llm_max_retries: 1 } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
    expect(provider.calls.length).toBe(2);
  });
  it('expect_json 时 malformed 视为可重试', async () => {
    const { gw } = setup({ faults: ['malformed'] });
    const r = await gw.chat({ scene: 'job_match', messages: msgs, expect_json: true });
    expect(r.attempts).toBe(2);
  });
  it('超时全部用尽 → AI_TIMEOUT 504', async () => {
    const { gw, log } = setup({ faults: ['timeout', 'timeout', 'timeout'], timeout: 20 });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      httpStatus: 504,
    });
    expect(log.rows.map((r) => r.error)).toEqual(['timeout', 'timeout', 'timeout']);
  });
  it('默认超时 60s', async () => {
    await expect(
      new ConfigProvider(new StaticConfigSource()).get().then((c) => c.routes.job_match.timeout_ms),
    ).resolves.toBe(60_000);
  });
});

describe('熔断', () => {
  it('默认关闭：花费再高也放行', async () => {
    const { gw, log } = setup();
    log.extraSpend = 100;
    await expect(gw.chat({ scene: 'qa', messages: msgs })).resolves.toBeTruthy();
  });
  it('开启且超预算 → 503 AI_CIRCUIT_OPEN，不调上游', async () => {
    const { gw, log, provider } = setup({
      cfg: { circuit_enabled: 'true', daily_budget_usd: '5' },
    });
    log.extraSpend = 5;
    const e = await gw.chat({ scene: 'qa', messages: msgs }).catch((x) => x);
    expect(e).toMatchObject({ code: 'AI_CIRCUIT_OPEN', httpStatus: 503 });
    expect(provider.calls.length).toBe(0);
    expect(log.rows.length).toBe(0);
  });
});

describe('成本与日志', () => {
  it('单价计算', () => {
    expect(
      calcCost(
        'grok-4.3',
        { tokens_in: 1_000_000, tokens_cached: 0, tokens_out: 1_000_000 },
        DEFAULT_PRICES,
      ),
    ).toBe(3.75);
    expect(
      calcCost(
        'grok-4.7',
        { tokens_in: 1_000_000, tokens_cached: 0, tokens_out: 1_000_000 },
        DEFAULT_PRICES,
      ),
    ).toBe(8);
    expect(
      calcCost('grok-4.7', { tokens_in: 4000, tokens_cached: 0, tokens_out: 4000 }, DEFAULT_PRICES),
    ).toBe(0.032);
  });
  it('每次尝试写一行，字段齐全', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    await gw.chat({
      scene: 'job_match',
      messages: msgs,
      user_id: 'u1',
      job_card_id: 'c1',
      step: 2,
      counted: true,
      redacted_count: 3,
    });
    expect(log.rows.length).toBe(2);
    expect(log.rows[1]).toMatchObject({
      scene: 'job_match',
      step: 2,
      model: 'grok-4.3',
      reasoning: 'low',
      tokens_in: 1000,
      tokens_out: 500,
      cost_usd: 0.0025,
      user_id: 'u1',
      job_card_id: 'c1',
      redacted_count: 3,
      counted: true,
      ok: true,
      attempt: 2,
    });
    expect(log.rows[0]).toMatchObject({ ok: false, error: '5xx', attempt: 1 });
  });
});

describe('测试钩子 MOCK_LLM_FAULT', () => {
  it('TEST_HOOKS_ENABLED 未开时忽略', async () => {
    const { gw } = setup({ env: { MOCK_LLM_FAULT: '5xx' } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).resolves.toMatchObject({ attempts: 1 });
  });
  it('开启后注入 5xx', async () => {
    const { gw } = setup({ env: { MOCK_LLM_FAULT: '5xx', TEST_HOOKS_ENABLED: 'true' } });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
  });
  it('开启后注入 timeout', async () => {
    const { gw } = setup({
      env: { MOCK_LLM_FAULT: 'timeout', TEST_HOOKS_ENABLED: 'true' },
      timeout: 10,
    });
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
    });
  });
  it('开启后注入 malformed（expect_json）', async () => {
    const { gw } = setup({ env: { MOCK_LLM_FAULT: 'malformed', TEST_HOOKS_ENABLED: 'true' } });
    await expect(
      gw.chat({ scene: 'job_plan', messages: msgs, expect_json: true }),
    ).rejects.toMatchObject({ code: 'AI_UPSTREAM_ERROR' });
  });
  it('按 scene 限定；旧别名 error/bad_json 不再生效', () => {
    const env = { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: 'job_match:malformed' };
    expect(faultFromEnv('job_match', env)).toBe('malformed');
    expect(faultFromEnv('qa', env)).toBeNull();
    expect(faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx' })).toBe('5xx');
    expect(faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: 'error' })).toBeNull();
    expect(
      faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: 'bad_json' }),
    ).toBeNull();
    expect(
      faultFromEnv('qa', { TEST_HOOKS_ENABLED: 'false', MOCK_LLM_FAULT: 'timeout' }),
    ).toBeNull();
  });
});

describe('流式', () => {
  it('输出 delta 与 done，并记日志', async () => {
    const { gw, log } = setup();
    let text = '';
    let done = false;
    for await (const c of gw.stream({ scene: 'qa', messages: msgs })) {
      if (c.type === 'delta') text += c.text;
      else done = true;
    }
    expect(text).toContain('mock');
    expect(done).toBe(true);
    expect(log.rows[0]!.ok).toBe(true);
  });
  it('首个 delta 前失败会重试', async () => {
    const { gw, log } = setup({ faults: ['5xx'] });
    for await (const chunk of gw.stream({ scene: 'qa', messages: msgs })) {
      expect(chunk.type === 'delta' || chunk.type === 'done').toBe(true);
    }
    expect(log.rows.map((r) => r.ok)).toEqual([false, true]);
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
    const e = await p
      .chat({
        model: 'grok-4.7',
        reasoning: 'low',
        messages: msgs,
        max_tokens: 10,
        scene: 'qa',
        signal: new AbortController().signal,
      })
      .catch((x: unknown) => x);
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

describe('熔断事件 llm_circuit_open（§6.1）', () => {
  it('熔断时不写 llm_call_log，写 event 且同日 5 分钟节流，跨日可再记', async () => {
    const provider = new MockProvider();
    const log = new InMemoryLogWriter();
    log.extraSpend = 20;
    const events = new InMemoryEventWriter();
    let t = Date.parse('2026-10-23T02:00:00Z'); // 上海 10:00
    const gw = new LLMGateway({
      provider,
      log,
      events,
      env: {},
      now: () => t,
      config: new ConfigProvider(
        new StaticConfigSource({ circuit_enabled: true, daily_budget_usd: 15 }),
        0,
      ),
    });
    const call = () => gw.chat({ scene: 'qa', messages: msgs });
    await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    t += 60_000;
    await expect(call()).rejects.toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      name: 'llm_circuit_open',
      props: { budget_usd: 15, day: '2026-10-23' },
    });
    t += 4 * 60_000;
    await expect(call()).rejects.toThrow();
    expect(events.rows).toHaveLength(2);
    t = Date.parse('2026-10-23T16:00:30Z'); // 上海次日 00:00:30
    await expect(call()).rejects.toThrow();
    expect(events.rows).toHaveLength(3);
    expect(log.rows).toHaveLength(0);
  });
  it('PgLogWriter 落 job_card_id 与 attempt', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const w = new PgLogWriter({
      query: async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [] };
      },
    });
    await w.write({
      user_id: 'u',
      job_card_id: 'c',
      scene: 'job_match',
      step: 2,
      model: 'grok-4.3',
      reasoning: 'low',
      tokens_in: 1,
      tokens_cached: 0,
      tokens_out: 1,
      cost_usd: 0,
      latency_ms: 1,
      ok: true,
      counted: false,
      redacted_count: 0,
      attempt: 2,
      error: null,
    });
    expect(calls[0]!.sql).toMatch(/job_card_id, attempt/);
    expect(calls[0]!.params.slice(0, 3)).toEqual(['u', 'c', 2]);
  });
  it('llm_timeout_ms 按场景覆盖超时', () => {
    expect(buildConfig({ llm_timeout_ms: { qa: 15000, bogus: 1 } }).routes.qa.timeout_ms).toBe(
      15000,
    );
  });
});
