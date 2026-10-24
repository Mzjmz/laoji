import { describe, it, expect } from 'vitest';
import {
  LLMGateway,
  MockProvider,
  XaiProvider,
  ConfigProvider,
  StaticConfigSource,
  InMemoryLogWriter,
  InMemoryEventWriter,
  EmbedInputError,
  LLMError,
  UpstreamError,
  EMBED_BATCH_MAX,
  EMBEDDING_DIM,
  buildConfig,
  calcEmbedCost,
  DEFAULT_EMBED_PRICES,
  EMBEDDING_UPSTREAM,
  embeddingUpstream,
  type MockFault,
  type Usage,
} from '../../../src/server/llm/index.js';

const LOG_KEYS = [
  'user_id',
  'job_card_id',
  'scene',
  'step',
  'model',
  'reasoning',
  'tokens_in',
  'tokens_cached',
  'tokens_out',
  'cost_usd',
  'latency_ms',
  'ok',
  'counted',
  'redacted_count',
  'attempt',
  'error',
];

function setup(
  opts: {
    faults?: MockFault[];
    cfg?: Record<string, unknown>;
    env?: Record<string, string | undefined>;
    timeout?: number;
    usage?: Partial<Usage>;
    embedDim?: number;
  } = {},
) {
  const provider = new MockProvider({
    faults: opts.faults,
    usage: opts.usage ?? { tokens_in: 1000, tokens_cached: 0, tokens_out: 0 },
    embedDim: opts.embedDim,
  });
  const log = new InMemoryLogWriter();
  const events = new InMemoryEventWriter();
  const sleeps: number[] = [];
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(opts.cfg ?? {}), 0),
    log,
    events,
    env: opts.env ?? {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    timeoutMsOverride: opts.timeout,
  });
  return { gw, provider, log, events, sleeps };
}

describe('embed 正常', () => {
  it('返回 1024 维向量、模型 id，并写一行成功日志且不含原文', async () => {
    const text = 'PROBE_EMBED_TEXT_NORMAL';
    const { gw, provider, log } = setup();
    const r = await gw.embed([text, '另一条'], 'embedding', { user_id: 'u1' });
    expect(r).toMatchObject({
      model: 'xai:v1@1024',
      attempts: 1,
      usage: { tokens_in: 1000, tokens_cached: 0, tokens_out: 0 },
      cost_usd: 0.00125,
    });
    expect(r.vectors).toHaveLength(2);
    expect(r.vectors.every((v) => v.length === EMBEDDING_DIM)).toBe(true);
    expect(r.vectors[0]!.join(',')).not.toBe(r.vectors[1]!.join(','));
    expect(provider.embedCalls[0]).toMatchObject({
      model: 'xai:v1@1024',
      dimensions: EMBEDDING_DIM,
      scene: 'embedding',
      texts: [text, '另一条'],
    });
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({
      ok: true,
      scene: 'embedding',
      model: 'xai:v1@1024',
      reasoning: null,
      user_id: 'u1',
      attempt: 1,
      error: null,
    });
    expect(JSON.stringify(log.rows)).not.toContain(text);
    expect(JSON.stringify(log.rows)).not.toContain('另一条');
  });
});

describe('embed 入参', () => {
  it('空数组拒绝，不打上游、不写日志', async () => {
    const { gw, provider, log } = setup();
    const e = await gw.embed([], 'embedding').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(EmbedInputError);
    expect(e).toMatchObject({ reason: 'empty' });
    expect(e).not.toBeInstanceOf(LLMError);
    expect(provider.embedCalls).toHaveLength(0);
    expect(log.rows).toHaveLength(0);
  });
  it('超过单批上限拒绝；刚好上限放行', async () => {
    const { gw, provider, log } = setup();
    const over = Array.from({ length: EMBED_BATCH_MAX + 1 }, () => 'x');
    await expect(gw.embed(over, 'embedding')).rejects.toMatchObject({ reason: 'over_batch' });
    expect(provider.embedCalls).toHaveLength(0);
    expect(log.rows).toHaveLength(0);
    const ok = await gw.embed(
      Array.from({ length: EMBED_BATCH_MAX }, () => 'y'),
      'embedding',
    );
    expect(ok.vectors).toHaveLength(EMBED_BATCH_MAX);
    expect(ok.vectors[0]).toHaveLength(EMBEDDING_DIM);
    expect(provider.embedCalls).toHaveLength(1);
  });
});

describe('embed 维度不符', () => {
  it('不是 1024 维则按 malformed 重试后 AI_UPSTREAM_ERROR，不把原文写入日志', async () => {
    const text = 'PROBE_EMBED_DIM';
    const { gw, provider, log } = setup({ embedDim: 3 });
    const e = await gw.embed([text], 'embedding').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LLMError);
    expect(e).toMatchObject({ code: 'AI_UPSTREAM_ERROR', httpStatus: 502 });
    expect(provider.embedCalls).toHaveLength(3);
    expect(log.rows.map((r) => [r.ok, r.error, r.attempt])).toEqual([
      [false, 'malformed', 1],
      [false, 'malformed', 2],
      [false, 'malformed', 3],
    ]);
    expect(JSON.stringify(log.rows)).not.toContain(text);
  });
});

describe('embed 熔断', () => {
  it('开启且超预算 → 503 AI_CIRCUIT_OPEN，不调上游、不写 llm_call_log，写 event', async () => {
    const { gw, provider, log, events } = setup({
      cfg: { circuit_enabled: 'true', daily_budget_usd: '5' },
    });
    log.extraSpend = 5;
    const e = await gw.embed(['hello'], 'embedding').catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'AI_CIRCUIT_OPEN', httpStatus: 503 });
    expect(provider.embedCalls).toHaveLength(0);
    expect(log.rows).toHaveLength(0);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ name: 'llm_circuit_open', props: { budget_usd: 5 } });
  });
});

describe('embed 故障注入', () => {
  const on = { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'staging' };
  it('白名单内 5xx / timeout / malformed 生效', async () => {
    const five = setup({ env: { ...on, MOCK_LLM_FAULT: '5xx' } });
    await expect(five.gw.embed(['hello'], 'embedding')).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
    expect(five.provider.embedCalls).toHaveLength(0);
    expect(five.log.rows.map((r) => r.error)).toEqual(['5xx', '5xx', '5xx']);

    const timed = setup({ env: { ...on, MOCK_LLM_FAULT: 'timeout', APP_ENV: 'dev' }, timeout: 20 });
    await expect(timed.gw.embed(['hello'], 'embedding')).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      httpStatus: 504,
    });

    const bad = setup({ env: { ...on, MOCK_LLM_FAULT: 'embedding:malformed' } });
    await expect(bad.gw.embed(['hello'], 'embedding')).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
    expect(bad.log.rows.every((r) => r.error === 'malformed')).toBe(true);
  });
  it('按 scene 限定时不影响 chat', async () => {
    const { gw } = setup({ env: { ...on, MOCK_LLM_FAULT: 'embedding:5xx' } });
    await expect(
      gw.chat({ scene: 'qa', messages: [{ role: 'user', content: 'hi' }] }),
    ).resolves.toMatchObject({ attempts: 1 });
    await expect(gw.embed(['hi'], 'embedding')).rejects.toMatchObject({
      code: 'AI_UPSTREAM_ERROR',
    });
  });
  it('mock 故障序列：5xx 一次后成功，含退避', async () => {
    const { gw, log, sleeps } = setup({ faults: ['5xx'] });
    const r = await gw.embed(['hello'], 'embedding');
    expect(r.attempts).toBe(2);
    expect(r.vectors[0]).toHaveLength(EMBEDDING_DIM);
    expect(log.rows.map((x) => x.ok)).toEqual([false, true]);
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThan(0);
  });
});

describe('embed 生产环境钩子不生效', () => {
  it('未设 APP_ENV、prod、production，或未开 TEST_HOOKS_ENABLED，一律不注入', async () => {
    const envs = [
      { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx' },
      { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx', APP_ENV: 'prod' },
      { TEST_HOOKS_ENABLED: 'true', MOCK_LLM_FAULT: '5xx', APP_ENV: 'production' },
      {
        TEST_HOOKS_ENABLED: 'true',
        MOCK_LLM_FAULT: 'timeout',
        APP_ENV: 'staging',
        VERCEL_ENV: 'production',
      },
      { MOCK_LLM_FAULT: '5xx', APP_ENV: 'staging' },
    ];
    for (const env of envs) {
      const { gw, log } = setup({ env });
      await expect(gw.embed(['ok'], 'embedding')).resolves.toMatchObject({
        attempts: 1,
        model: 'xai:v1@1024',
      });
      expect(log.rows.at(-1)).toMatchObject({ ok: true, attempt: 1 });
    }
  });
});

describe('embed 计费与日志字段', () => {
  it('只按 input token 计费，字段与 chat 相同，不含原文', async () => {
    const text = 'PROBE_EMBED_BILLING_DO_NOT_LOG';
    const usage = { tokens_in: 1_000_000, tokens_cached: 200_000, tokens_out: 50 };
    const { gw, log } = setup({ usage });
    const r = await gw.embed([text], 'embedding', {
      user_id: 'u1',
      job_card_id: 'c1',
      step: 1,
      counted: true,
      redacted_count: 2,
    });
    expect(calcEmbedCost('xai:v1@1024', usage, DEFAULT_EMBED_PRICES)).toBe(1.25);
    expect(r.cost_usd).toBe(1.25);
    expect(Object.keys(log.rows[0]!).sort()).toEqual([...LOG_KEYS].sort());
    expect(log.rows[0]).toMatchObject({
      user_id: 'u1',
      job_card_id: 'c1',
      scene: 'embedding',
      step: 1,
      model: 'xai:v1@1024',
      reasoning: null,
      tokens_in: 1_000_000,
      tokens_cached: 200_000,
      tokens_out: 50,
      cost_usd: 1.25,
      ok: true,
      counted: true,
      redacted_count: 2,
      attempt: 1,
      error: null,
    });
    expect(log.rows[0]!.latency_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(log.rows)).not.toContain(text);
  });
  it('price_table 覆盖向量单价；llm_timeout_ms 覆盖 embedding 超时', () => {
    const c = buildConfig({
      price_table: { 'xai:v1@1024': { in: 0.2 } },
      llm_timeout_ms: { embedding: 15000, bogus: 1 },
    });
    expect(c.embed_prices['xai:v1@1024'].in).toBe(0.2);
    expect(c.embed_routes['embedding']).toMatchObject({
      model: 'xai:v1@1024',
      dimensions: 1024,
      timeout_ms: 15000,
      batch_max: EMBED_BATCH_MAX,
    });
    expect(c.routes.qa.timeout_ms).toBe(60_000);
  });
});

describe('XaiProvider.embed（假 transport）', () => {
  const req = (texts: string[], signal = new AbortController().signal) => ({
    model: 'xai:v1@1024' as const,
    texts,
    dimensions: EMBEDDING_DIM,
    scene: 'embedding' as const,
    signal,
  });
  it('上游 model 与 dimensions 取自映射表，按 index 还原向量，错误信息不含密钥和原文', async () => {
    const spec = embeddingUpstream('xai:v1@1024');
    expect(spec).toEqual(EMBEDDING_UPSTREAM['xai:v1@1024']);
    expect(spec).toEqual({ model: 'v1', dimensions: 1024 });
    let captured: { url: string; body: string; auth: string } | undefined;
    const fakeFetch: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      captured = {
        url: String(url),
        body: typeof init?.body === 'string' ? init.body : '',
        auth: headers.get('authorization') ?? '',
      };
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0.2, 0.3] },
            { index: 0, embedding: [0.1, 0.4] },
          ],
          usage: { prompt_tokens: 9, total_tokens: 9 },
        }),
        { status: 200 },
      );
    };
    const p = new XaiProvider('sk-SECRET', 'https://example.invalid/v1', fakeFetch);
    const ok = await p.embed({ ...req(['PROBE_INPUT', 'second']), dimensions: 8 });
    expect(ok.vectors).toEqual([
      [0.1, 0.4],
      [0.2, 0.3],
    ]);
    expect(ok.usage).toEqual({ tokens_in: 9, tokens_cached: 0, tokens_out: 0 });
    expect(captured?.url).toBe('https://example.invalid/v1/embeddings');
    expect(captured?.auth).toBe('Bearer sk-SECRET');
    expect(JSON.parse(captured?.body ?? '{}')).toEqual({
      model: spec.model,
      input: ['PROBE_INPUT', 'second'],
      dimensions: spec.dimensions,
    });

    const failFetch: typeof fetch = async () => new Response('oops', { status: 503 });
    const bad = new XaiProvider('sk-SECRET', 'https://example.invalid/v1', failFetch);
    const e = await bad.embed(req(['PROBE_INPUT'])).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpstreamError);
    expect(e).toMatchObject({ kind: '5xx' });
    const msg = e instanceof Error ? e.message : '';
    expect(msg).not.toContain('SECRET');
    expect(msg).not.toContain('PROBE_INPUT');
  });
  it('未知产品 id 抛明确错误，不打上游', async () => {
    expect(() => embeddingUpstream('xai:v1@512')).toThrow('unknown embedding model: xai:v1@512');
    let calls = 0;
    const fakeFetch: typeof fetch = async () => {
      calls += 1;
      return new Response('nope', { status: 500 });
    };
    const p = new XaiProvider('sk-SECRET', 'https://example.invalid/v1', fakeFetch);
    const e = await p
      .embed({ ...req(['PROBE_INPUT']), model: 'xai:missing@1024' as 'xai:v1@1024' })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(UpstreamError);
    expect((e as Error).message).toBe('unknown embedding model: xai:missing@1024');
    expect(calls).toBe(0);
  });
  it('非法 JSON 视为 malformed', async () => {
    const fakeFetch: typeof fetch = async () => new Response('not-json', { status: 200 });
    const p = new XaiProvider('sk-SECRET', 'https://example.invalid/v1', fakeFetch);
    await expect(p.embed(req(['x']))).rejects.toMatchObject({ kind: 'malformed' });
  });
});
