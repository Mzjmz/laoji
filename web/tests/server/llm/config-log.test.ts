import { describe, it, expect } from 'vitest';
import {
  ConfigProvider,
  StaticConfigSource,
  buildConfig,
  DEFAULT_PRICES,
  invalidateConfigCaches,
} from '../../../src/server/llm/config.js';
import { calcCost } from '../../../src/server/llm/cost.js';
import { LLMGateway } from '../../../src/server/llm/gateway.js';
import {
  InMemoryEventWriter,
  InMemoryLogWriter,
  PgLogWriter,
} from '../../../src/server/llm/log.js';
import { MockProvider } from '../../../src/server/llm/providers.js';

describe('配置', () => {
  it('默认超时 60s', async () => {
    await expect(
      new ConfigProvider(new StaticConfigSource()).get().then((c) => c.routes.job_match.timeout_ms),
    ).resolves.toBe(60_000);
  });
  it('llm_timeout_ms 按场景覆盖超时，未知场景忽略', () => {
    expect(buildConfig({ llm_timeout_ms: { qa: 15000, bogus: 1 } }).routes.qa.timeout_ms).toBe(
      15000,
    );
  });
  it('model_routes 覆盖模型与 max_tokens', () => {
    const c = buildConfig({
      model_routes: { job_analyze: { model: 'grok-4.3', max_tokens: 1234 } },
    });
    expect(c.routes.job_analyze).toMatchObject({ model: 'grok-4.3', max_tokens: 1234 });
  });
  it('TTL 内用缓存，TTL 上限被钳到 60s', async () => {
    let t = 0;
    const src = new StaticConfigSource({ circuit_enabled: false });
    const cp = new ConfigProvider(src, 10 * 60_000, () => t);
    await cp.get();
    src.values = { circuit_enabled: true };
    t = 59_000;
    expect((await cp.get()).circuit_enabled).toBe(false);
    t = 60_000;
    expect((await cp.get()).circuit_enabled).toBe(true);
  });
  it('invalidateConfigCaches 立即失效', async () => {
    const src = new StaticConfigSource({ circuit_enabled: false });
    const cp = new ConfigProvider(src, 60_000, () => 0);
    await cp.get();
    src.values = { circuit_enabled: true };
    invalidateConfigCaches();
    expect((await cp.get()).circuit_enabled).toBe(true);
  });
});

describe('成本', () => {
  it('单价计算', () => {
    const u = { tokens_in: 1_000_000, tokens_cached: 0, tokens_out: 1_000_000 };
    expect(calcCost('grok-4.3', u, DEFAULT_PRICES)).toBe(3.75);
    expect(calcCost('grok-4.7', u, DEFAULT_PRICES)).toBe(8);
    expect(
      calcCost('grok-4.7', { tokens_in: 4000, tokens_cached: 0, tokens_out: 4000 }, DEFAULT_PRICES),
    ).toBe(0.032);
  });
});

describe('日志', () => {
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
});

const circuitMsgs = [{ role: 'user' as const, content: 'hello' }];

function circuitSetup(cfg: Record<string, unknown>, spent: number) {
  const provider = new MockProvider();
  const log = new InMemoryLogWriter();
  log.extraSpend = spent;
  const events = new InMemoryEventWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    events,
    env: {},
    sleep: async () => {},
  });
  return { gw, provider, log, events };
}

describe('AC-16-5 预算熔断默认关闭', () => {
  it('空 system_config 时 circuit_enabled 为 false，花费 1000 仍放行且无 AI_CIRCUIT_OPEN 与 llm_circuit_open', async () => {
    const cfg = await new ConfigProvider(new StaticConfigSource({}), 0).get();
    expect(cfg.circuit_enabled).toBe(false);
    expect(cfg.daily_budget_usd).toBe(15);
    const { gw, provider, events } = circuitSetup({}, 1000);
    await expect(gw.chat({ scene: 'qa', messages: circuitMsgs })).resolves.toBeTruthy();
    expect(provider.calls).toHaveLength(1);
    expect(events.rows.map((row) => row.name)).not.toContain('llm_circuit_open');
  });

  it('circuit_enabled=true 且花费低于预算时调用成功', async () => {
    const { gw, provider, events } = circuitSetup(
      { circuit_enabled: true, daily_budget_usd: 15 },
      14,
    );
    await expect(gw.chat({ scene: 'qa', messages: circuitMsgs })).resolves.toBeTruthy();
    expect(provider.calls).toHaveLength(1);
    expect(events.rows.map((row) => row.name)).not.toContain('llm_circuit_open');
  });

  it('circuit_enabled=true 且花费达到或超过预算时 AI_CIRCUIT_OPEN', async () => {
    const { gw, provider } = circuitSetup({ circuit_enabled: true, daily_budget_usd: 15 }, 15);
    await expect(gw.chat({ scene: 'qa', messages: circuitMsgs })).rejects.toMatchObject({
      code: 'AI_CIRCUIT_OPEN',
      httpStatus: 503,
    });
    expect(provider.calls).toHaveLength(0);
  });
});
