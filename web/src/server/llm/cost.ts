import type { EventWriter } from './log.js';
import type { EmbeddingModelId, Usage } from './types.js';

export type ChatPrice = { in: number; cached: number; out: number };
/**
 * 计价键。xAI 仍是 grok-4.3 / grok-4.7，可被 system_config.price_table 覆盖。
 * 其他提供方是 `provider:model`（例如 openai:gpt-4o）。
 */
export type ChatPrices = Record<string, ChatPrice>;
export type EmbedPrices = Record<EmbeddingModelId, { in: number }>;

/** 缺单价时写的 event.name。不建 cost_alert_log 表。 */
export const COST_ALERT_EVENT = 'cost_alert_log';

/**
 * 每个 EventWriter、每个模型只告警一次。
 * 生产进程只有 getLlmGateway 上的那一个 writer，所以每个模型每个进程只写一次。
 */
const missingPriceSeen = new WeakMap<EventWriter, Set<string>>();

/** xAI 用裸模型名；其余提供方用 `provider:model`。 */
export function chatPriceKey(provider: string, model: string): string {
  if (provider === 'xai') return model;
  return `${provider}:${model}`;
}

export function isChatPrice(v: unknown): v is ChatPrice {
  if (v === null || typeof v !== 'object') return false;
  const p = v as { in?: unknown; cached?: unknown; out?: unknown };
  return (
    typeof p.in === 'number' &&
    Number.isFinite(p.in) &&
    typeof p.cached === 'number' &&
    Number.isFinite(p.cached) &&
    typeof p.out === 'number' &&
    Number.isFinite(p.out)
  );
}

/** `provider:model`。xAI 对话键不含冒号；`xai:` 开头不进对话价表。 */
export function isProviderModelKey(key: string): boolean {
  const i = key.indexOf(':');
  if (i <= 0 || i === key.length - 1) return false;
  if (/\s/.test(key)) return false;
  return key.slice(0, i) !== 'xai';
}

function claimMissing(events: EventWriter, model: string): boolean {
  let seen = missingPriceSeen.get(events);
  if (!seen) {
    seen = new Set<string>();
    missingPriceSeen.set(events, seen);
  }
  if (seen.has(model)) return false;
  seen.add(model);
  return true;
}

function noteMissingPrice(model: string, events: EventWriter | undefined): void {
  if (!events || !claimMissing(events, model)) return;
  try {
    void events.write(COST_ALERT_EVENT, { model, cost_usd: 0 }).catch(() => undefined);
  } catch {
    /* 告警失败不影响计价 */
  }
}

/**
 * USD，按百万 token 单价；cached 部分按缓存价，其余按输入价。保留 6 位小数（numeric(10,6)）。
 * 查不到完整单价时为 0，并向 events 写一次 cost_alert_log。
 */
export function calcCost(
  model: string,
  u: Usage,
  prices: ChatPrices,
  events?: EventWriter,
): number {
  const p = prices[model];
  if (!isChatPrice(p)) {
    noteMissingPrice(model, events);
    return 0;
  }
  const cached = Math.min(u.tokens_cached, u.tokens_in);
  const c = ((u.tokens_in - cached) * p.in + cached * p.cached + u.tokens_out * p.out) / 1_000_000;
  return Math.round(c * 1e6) / 1e6;
}

/**
 * 向量单价（USD/百万 input token）。公开定价页没有列出，未知前按 grok-4.3 输入价上界估
 * （架构复核 B3）。只按 input tokens 计，cached / output 不计。
 * 可用 system_config.price_table['xai:v1@1024'].in 覆盖。
 */
export const DEFAULT_EMBED_PRICES: EmbedPrices = {
  'xai:v1@1024': { in: 1.25 },
};

/** 向量成本：只乘 input token，保留 6 位小数（numeric(10,6)）。 */
export function calcEmbedCost(model: EmbeddingModelId, u: Usage, prices: EmbedPrices): number {
  const c = (u.tokens_in * prices[model].in) / 1_000_000;
  return Math.round(c * 1e6) / 1e6;
}
