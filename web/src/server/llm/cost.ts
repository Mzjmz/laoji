import type { ModelId, Usage } from './types.js';
import type { GatewayConfig } from './config.js';
/** USD，按百万 token 单价；cached 部分按缓存价，其余按输入价。保留 6 位小数（numeric(10,6)）。 */
export function calcCost(model: ModelId, u: Usage, prices: GatewayConfig['prices']): number {
  const p = prices[model];
  const cached = Math.min(u.tokens_cached, u.tokens_in);
  const c = ((u.tokens_in - cached) * p.in + cached * p.cached + u.tokens_out * p.out) / 1_000_000;
  return Math.round(c * 1e6) / 1e6;
}
