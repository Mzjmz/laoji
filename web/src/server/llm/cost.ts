import type { EmbeddingModelId, ModelId, Usage } from './types.js';

export type ChatPrices = Record<ModelId, { in: number; cached: number; out: number }>;
export type EmbedPrices = Record<EmbeddingModelId, { in: number }>;

/** USD，按百万 token 单价；cached 部分按缓存价，其余按输入价。保留 6 位小数（numeric(10,6)）。 */
export function calcCost(model: ModelId, u: Usage, prices: ChatPrices): number {
  const p = prices[model];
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
