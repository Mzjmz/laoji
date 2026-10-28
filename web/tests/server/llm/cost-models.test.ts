import { describe, expect, it } from 'vitest';
import {
  buildConfig,
  ConfigProvider,
  DEFAULT_PRICES,
  StaticConfigSource,
} from '../../../src/server/llm/config.js';
import {
  calcCost,
  chatPriceKey,
  COST_ALERT_EVENT,
  isProviderModelKey,
} from '../../../src/server/llm/cost.js';
import { LLMGateway } from '../../../src/server/llm/gateway.js';
import {
  InMemoryEventWriter,
  InMemoryLogWriter,
  PgLogWriter,
  type LlmCallLogRow,
} from '../../../src/server/llm/log.js';
import { MockProvider } from '../../../src/server/llm/providers.js';

const million = { tokens_in: 1_000_000, tokens_cached: 0, tokens_out: 1_000_000 };

function row(over: Partial<LlmCallLogRow> = {}): LlmCallLogRow {
  return {
    user_id: 'u',
    job_card_id: 'c',
    scene: 'qa',
    step: null,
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
    attempt: 1,
    error: null,
    ...over,
  };
}

describe('非 xAI 模型计价与日志', () => {
  it('已知 grok 单价与 main 一致，含缓存价', () => {
    expect(calcCost('grok-4.3', million, DEFAULT_PRICES)).toBe(3.75);
    expect(calcCost('grok-4.7', million, DEFAULT_PRICES)).toBe(8);
    expect(
      calcCost(
        'grok-4.3',
        { tokens_in: 1_000_000, tokens_cached: 250_000, tokens_out: 0 },
        DEFAULT_PRICES,
      ),
    ).toBe(0.9875);
    expect(chatPriceKey('xai', 'grok-4.3')).toBe('grok-4.3');
    expect(chatPriceKey('xai', 'grok-4.7')).toBe('grok-4.7');
    expect(chatPriceKey('openai', 'gpt-4o')).toBe('openai:gpt-4o');
  });

  it('price_table 覆盖 grok，并读入 provider:model，不改默认表', () => {
    const before = { ...DEFAULT_PRICES['grok-4.3'] };
    const cfg = buildConfig({
      price_table: {
        'grok-4.3': { in: 9, out: 8 },
        'openai:gpt-4o': { in: 5, cached: 1, out: 15 },
        'openai:incomplete': { in: 1, out: 2 },
        source: 'https://docs.x.ai/developers/pricing',
        checked: '2026-10-22',
        'xai:v1@1024': { in: 0.2 },
      },
    });
    expect(DEFAULT_PRICES['grok-4.3']).toEqual(before);
    expect(cfg.prices['grok-4.3']).toEqual({ in: 9, cached: 0.2, out: 8 });
    expect(cfg.prices['grok-4.7']).toEqual(DEFAULT_PRICES['grok-4.7']);
    expect(cfg.prices['openai:gpt-4o']).toEqual({ in: 5, cached: 1, out: 15 });
    expect(cfg.prices['openai:incomplete']).toBeUndefined();
    expect(cfg.prices['source']).toBeUndefined();
    expect(cfg.prices['xai:v1@1024']).toBeUndefined();
    expect(cfg.embed_prices['xai:v1@1024'].in).toBe(0.2);
    expect(isProviderModelKey('openai:gpt-4o')).toBe(true);
    expect(isProviderModelKey('xai:v1@1024')).toBe(false);
    expect(isProviderModelKey('grok-4.3')).toBe(false);
    expect(calcCost('openai:gpt-4o', million, cfg.prices)).toBe(20);
    expect(calcCost(chatPriceKey('openai', 'gpt-4o'), million, cfg.prices)).toBe(20);
  });

  it('未知模型计 0，同一 writer 每个模型只告警一次', () => {
    const events = new InMemoryEventWriter();
    expect(calcCost('openai:gpt-4o', million, DEFAULT_PRICES, events)).toBe(0);
    expect(calcCost('openai:gpt-4o', million, DEFAULT_PRICES, events)).toBe(0);
    expect(calcCost('deepseek:deepseek-chat', million, DEFAULT_PRICES, events)).toBe(0);
    const alerts = events.rows.filter((r) => r.name === COST_ALERT_EVENT);
    expect(alerts).toEqual([
      { name: 'cost_alert_log', props: { model: 'openai:gpt-4o', cost_usd: 0 } },
      { name: 'cost_alert_log', props: { model: 'deepseek:deepseek-chat', cost_usd: 0 } },
    ]);
    const again = new InMemoryEventWriter();
    expect(calcCost('openai:gpt-4o', million, DEFAULT_PRICES, again)).toBe(0);
    expect(again.rows).toHaveLength(1);
  });

  it('单价显式为 0 时不计告警', () => {
    const events = new InMemoryEventWriter();
    const prices = { ...DEFAULT_PRICES, 'openai:gpt-4o': { in: 0, cached: 0, out: 0 } };
    expect(calcCost('openai:gpt-4o', million, prices, events)).toBe(0);
    expect(events.rows).toEqual([]);
  });

  it('llm_call_log.model 接受非 xAI 名字，熔断仍加已记录花费', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const pg = new PgLogWriter({
      query: async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [] };
      },
    });
    await pg.write(row({ model: 'openai:gpt-4o', cost_usd: 0 }));
    expect(calls[0]!.params[4]).toBe('openai:gpt-4o');
    const mem = new InMemoryLogWriter();
    mem.extraSpend = 14;
    await mem.write(
      row({
        model: 'openai:gpt-4o',
        cost_usd: calcCost('openai:gpt-4o', million, DEFAULT_PRICES),
      }),
    );
    expect(await mem.todaySpendUsd()).toBe(14);
  });
});

const msgs = [{ role: 'user' as const, content: 'hello' }];
const usage = { tokens_in: 1_000_000, tokens_cached: 0, tokens_out: 1_000_000 };

function gateway(cfg: Record<string, unknown>, spent = 0) {
  const provider = new MockProvider({ usage });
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
  return { gw, log, events };
}

describe('网关按字符串模型计价', () => {
  it('已知 grok 结果与 calcCost 一致，不告警', async () => {
    const { gw, log, events } = gateway({});
    const res = await gw.chat({ scene: 'qa', messages: msgs });
    expect(res.model).toBe('grok-4.3');
    expect(res.cost_usd).toBe(3.75);
    expect(res.cost_usd).toBe(calcCost('grok-4.3', usage, DEFAULT_PRICES));
    expect(log.rows[0]?.cost_usd).toBe(3.75);
    expect(events.rows.map((r) => r.name)).not.toContain('cost_alert_log');
  });

  it('price_table 里的 provider:model 按配置计价', async () => {
    const { gw, events } = gateway({
      model_routes: { qa: { model: 'openai:gpt-4o' } },
      price_table: { 'openai:gpt-4o': { in: 5, cached: 1, out: 15 } },
    });
    const res = await gw.chat({ scene: 'qa', messages: msgs });
    expect(res.model).toBe('openai:gpt-4o');
    expect(res.cost_usd).toBe(20);
    expect(events.rows.map((r) => r.name)).not.toContain('cost_alert_log');
  });

  it('未知模型两次调用只告警一次，花费记 0', async () => {
    const { gw, log, events } = gateway({
      model_routes: { qa: { model: 'openai:gpt-4o' } },
    });
    const a = await gw.chat({ scene: 'qa', messages: msgs });
    const b = await gw.chat({ scene: 'qa', messages: msgs });
    expect(a.cost_usd).toBe(0);
    expect(b.cost_usd).toBe(0);
    expect(log.rows.map((r) => r.model)).toEqual(['openai:gpt-4o', 'openai:gpt-4o']);
    expect(log.rows.map((r) => r.cost_usd)).toEqual([0, 0]);
    expect(events.rows.filter((r) => r.name === 'cost_alert_log')).toHaveLength(1);
    expect(await log.todaySpendUsd()).toBe(0);
  });

  it('熔断仍按已记录花费，未知模型不另计', async () => {
    const { gw, log, events } = gateway(
      {
        circuit_enabled: true,
        daily_budget_usd: 15,
        model_routes: { qa: { model: 'openai:gpt-4o' } },
      },
      15,
    );
    await expect(gw.chat({ scene: 'qa', messages: msgs })).rejects.toMatchObject({
      code: 'AI_CIRCUIT_OPEN',
      httpStatus: 503,
    });
    expect(log.rows).toHaveLength(0);
    expect(events.rows.map((r) => r.name)).toEqual(['llm_circuit_open']);
  });
});
