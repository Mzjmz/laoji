import { describe, expect, it } from 'vitest';
import { getDeps, registerDepsFactory, setDeps } from '@/server/kb/context';
import { GatewayEmbedder } from '@/server/kb/embed-gateway';
import { GatewayChatLlm } from '@/server/kb/llm-gateway';
import { MockLlm, toLlmHttpError, type LlmStreamChunk } from '@/server/kb/llm';
import { HttpError } from '@/server/http/respond';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway, type GatewayRequest } from '@/server/llm/gateway';
import { getLlmGateway } from '@/server/llm/instance';
import { InMemoryEventWriter, InMemoryLogWriter } from '@/server/llm/log';
import { MockProvider, providerFromEnv } from '@/server/llm/providers';
import { LLMError, type LLMProvider } from '@/server/llm/types';

const messages = [
  { role: 'system' as const, content: '只输出 JSON' },
  { role: 'user' as const, content: '虚构整理：周一复盘' },
];

const baseReq: GatewayRequest = {
  scene: 'organize',
  messages,
  reasoning: 'high',
  json_schema: { name: 'organize_items', schema: { type: 'object' } },
  user_id: '11111111-1111-4111-8111-111111111111',
  job_card_id: '22222222-2222-4222-8222-222222222222',
  step: 1,
  counted: true,
  redacted_count: 2,
};

function harness(
  provider: LLMProvider,
  cfg: Record<string, unknown> = {},
  streamLlm = new MockLlm(),
) {
  const log = new InMemoryLogWriter();
  const events = new InMemoryEventWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    events,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 1_000,
  });
  return { llm: new GatewayChatLlm(gw, streamLlm), log, events, streamLlm };
}

async function collect(src: AsyncIterable<LlmStreamChunk>): Promise<LlmStreamChunk[]> {
  const out: LlmStreamChunk[] = [];
  for await (const chunk of src) out.push(chunk);
  return out;
}

describe('GatewayChatLlm', () => {
  it('chat 原样把 scene、reasoning、messages 交给网关，日志不含原文', async () => {
    const provider = new MockProvider({ reply: () => '{"ok":true}' });
    const { llm, log, streamLlm } = harness(provider);
    const result = await llm.chat(baseReq);
    expect(result).toMatchObject({ content: '{"ok":true}', model: 'grok-4.3', attempts: 1 });
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toMatchObject({
      model: 'grok-4.3',
      reasoning: 'high',
      scene: 'organize',
      max_tokens: 6000,
      messages,
      json_schema: baseReq.json_schema,
    });
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({
      scene: 'organize',
      reasoning: 'high',
      user_id: baseReq.user_id,
      job_card_id: baseReq.job_card_id,
      step: 1,
      counted: true,
      redacted_count: 2,
      ok: true,
      error: null,
    });
    expect(JSON.stringify(log.rows)).not.toContain('周一复盘');
    expect(streamLlm.calls).toBe(0);
  });

  it('4.7 请求 high 仍发 low，首败降级 4.3 时保留请求的 reasoning', async () => {
    const provider = new MockProvider({ faults: ['5xx'], reply: () => '{"items":[]}' });
    const { llm, log } = harness(provider);
    const result = await llm.chat({
      scene: 'job_analyze',
      messages,
      reasoning: 'high',
      user_id: baseReq.user_id,
      step: 1,
    });
    expect(result).toMatchObject({ model: 'grok-4.3', attempts: 2, content: '{"items":[]}' });
    expect(provider.calls.map((call) => [call.model, call.reasoning, call.scene])).toEqual([
      ['grok-4.7', 'low', 'job_analyze'],
      ['grok-4.3', 'high', 'job_analyze'],
    ]);
    expect(provider.calls[0]?.max_tokens).toBe(4000);
    expect(log.rows.map((row) => [row.model, row.ok, row.error, row.reasoning])).toEqual([
      ['grok-4.7', false, '5xx', 'low'],
      ['grok-4.3', true, null, 'high'],
    ]);
  });

  it('熔断打开时抛 AI_CIRCUIT_OPEN，toLlmHttpError 文案不变，不调用模型也不写调用日志', async () => {
    const provider = new MockProvider();
    const { llm, log, events } = harness(provider, {
      circuit_enabled: true,
      daily_budget_usd: 15,
    });
    log.extraSpend = 16;
    let caught: unknown;
    try {
      await llm.chat(baseReq);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LLMError);
    expect(caught).toMatchObject({ code: 'AI_CIRCUIT_OPEN', httpStatus: 503 });
    const http = toLlmHttpError(caught);
    expect(http).toBeInstanceOf(HttpError);
    expect(http.code).toBe('AI_CIRCUIT_OPEN');
    expect(http.status).toBe(503);
    expect(http.message).toBe('服务繁忙，请稍后再试');
    expect(provider.calls).toHaveLength(0);
    expect(log.rows).toHaveLength(0);
    expect(events.rows.map((row) => row.name)).toEqual(['llm_circuit_open']);
    expect(JSON.stringify(events.rows)).not.toContain('周一复盘');
  });

  it('stream 仍走注入的 MockLlm，超时映射保持 AI_TIMEOUT', async () => {
    const provider = new MockProvider({ reply: () => '网关不该被 stream 调用' });
    const streamLlm = new MockLlm();
    streamLlm.deltas = ['根据你的笔记，', '可以这样理解。'];
    const { llm } = harness(provider, {}, streamLlm);
    const chunks = await collect(llm.stream({ scene: 'qa', messages }));
    expect(chunks).toEqual([
      { type: 'delta', text: '根据你的笔记，' },
      { type: 'delta', text: '可以这样理解。' },
      {
        type: 'done',
        usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
        model: 'grok-4.3',
        citations: [],
      },
    ]);
    expect(provider.calls).toHaveLength(0);
    expect(streamLlm.calls).toBe(1);
    expect(streamLlm.lastReq?.scene).toBe('qa');

    const failing = new MockLlm();
    failing.fault = 'timeout';
    const timed = harness(new MockProvider(), {}, failing);
    let caught: unknown;
    try {
      await collect(timed.llm.stream({ scene: 'chat', messages }));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LLMError);
    const http = toLlmHttpError(caught);
    expect(http.code).toBe('AI_TIMEOUT');
    expect(http.status).toBe(504);
    expect(http.message).toBe('模型响应超时，请重试');
    expect(timed.streamLlm.calls).toBe(1);
  });

  it('没有 XAI_API_KEY 时 chat 走 MockProvider，响应里没有密钥', async () => {
    const provider = providerFromEnv({});
    expect(provider.name).toBe('mock');
    expect(provider).toBeInstanceOf(MockProvider);
    const { llm, log } = harness(provider);
    const result = await llm.chat({ scene: 'ppt_outline', messages, reasoning: 'low' });
    const body = JSON.parse(result.content) as { mock?: boolean; scene?: string };
    expect(body).toMatchObject({ mock: true, scene: 'ppt_outline' });
    expect(result.model).toBe('grok-4.7');
    expect(JSON.stringify(result)).not.toMatch(/XAI_API_KEY|Bearer /);
    expect(JSON.stringify(log.rows)).not.toMatch(/XAI_API_KEY|Bearer /);
    if (provider instanceof MockProvider) {
      expect(provider.calls[0]).toMatchObject({
        scene: 'ppt_outline',
        model: 'grok-4.7',
        reasoning: 'low',
      });
    }
  });

  it('getLlmGateway 是同一实例，默认注册的 llm 是 GatewayChatLlm', async () => {
    expect(getLlmGateway()).toBe(getLlmGateway());
    setDeps(null);
    registerDepsFactory(null);
    await import('@/server/kb/deps');
    const env = { ...process.env };
    process.env.SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc';
    try {
      const deps = getDeps();
      expect(deps.llm).toBeInstanceOf(GatewayChatLlm);
      expect(deps.embedder).toBeInstanceOf(GatewayEmbedder);
      expect(deps.llm).not.toBeInstanceOf(MockLlm);
    } finally {
      process.env = env;
      setDeps(null);
    }
  });
});
