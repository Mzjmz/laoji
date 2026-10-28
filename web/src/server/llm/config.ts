import type { ChatScene, EmbedScene, EmbeddingModelId, ModelId } from './types.js';
import {
  DEFAULT_EMBED_PRICES,
  isChatPrice,
  isProviderModelKey,
  type ChatPrices,
  type EmbedPrices,
} from './cost.js';
export interface Route {
  model: ModelId;
  max_tokens: number;
  timeout_ms: number;
  fallback?: ModelId;
}
export interface EmbedRoute {
  model: EmbeddingModelId;
  dimensions: number;
  timeout_ms: number;
  batch_max: number;
}
/** 单次 embed 的 texts 条数上限。空数组与超批在进上游前拒绝。条目最多 20 块（技术方案 §5.2），64 盖住单条并留余量。 */
export const EMBED_BATCH_MAX = 64;
/** 一期向量维度。与模型 id `xai:v1@1024` 绑定，不符即报错。 */
export const EMBEDDING_DIM = 1024;
export const DEFAULT_ROUTES: Record<ChatScene, Route> = {
  qa: { model: 'grok-4.3', max_tokens: 2000, timeout_ms: 60_000 },
  chat: { model: 'grok-4.3', max_tokens: 2000, timeout_ms: 60_000 },
  reading: { model: 'grok-4.3', max_tokens: 3000, timeout_ms: 60_000 },
  title: { model: 'grok-4.3', max_tokens: 64, timeout_ms: 15_000 },
  organize: { model: 'grok-4.3', max_tokens: 6000, timeout_ms: 60_000 },
  job_analyze: { model: 'grok-4.7', max_tokens: 4000, timeout_ms: 60_000, fallback: 'grok-4.3' },
  job_match: { model: 'grok-4.3', max_tokens: 3000, timeout_ms: 60_000 },
  job_plan: { model: 'grok-4.3', max_tokens: 4000, timeout_ms: 60_000 },
  job_questions: { model: 'grok-4.7', max_tokens: 6000, timeout_ms: 60_000, fallback: 'grok-4.3' },
  ppt_outline: { model: 'grok-4.7', max_tokens: 4000, timeout_ms: 60_000, fallback: 'grok-4.3' },
  ppt_content: { model: 'grok-4.7', max_tokens: 8000, timeout_ms: 80_000, fallback: 'grok-4.3' },
};
export const DEFAULT_EMBED_ROUTES: Record<EmbedScene, EmbedRoute> = {
  embedding: {
    model: 'xai:v1@1024',
    dimensions: EMBEDDING_DIM,
    timeout_ms: 60_000,
    batch_max: EMBED_BATCH_MAX,
  },
};
/** 上游 POST /v1/embeddings 要的 model 名与 dimensions。产品 id 不在表里就抛错，不从 id 切段。 */
export interface EmbeddingUpstream {
  model: string;
  dimensions: number;
}
export const EMBEDDING_UPSTREAM = {
  'xai:v1@1024': { model: 'v1', dimensions: EMBEDDING_DIM },
} as const satisfies Record<EmbeddingModelId, EmbeddingUpstream>;
/** 查 EMBEDDING_UPSTREAM。未知产品 id 抛明确错误，调用方不应打上游。 */
export function embeddingUpstream(id: string): EmbeddingUpstream {
  if (!Object.hasOwn(EMBEDDING_UPSTREAM, id)) throw new Error(`unknown embedding model: ${id}`);
  return EMBEDDING_UPSTREAM[id as keyof typeof EMBEDDING_UPSTREAM];
}
export const DEFAULT_PRICES: ChatPrices = {
  'grok-4.3': { in: 1.25, cached: 0.2, out: 2.5 },
  'grok-4.7': { in: 2.0, cached: 0.5, out: 6.0 },
};
export interface GatewayConfig {
  routes: Record<ChatScene, Route>;
  embed_routes: Record<EmbedScene, EmbedRoute>;
  prices: ChatPrices;
  embed_prices: EmbedPrices;
  max_retries: number; // 首次之外最多再调几次（含降级），默认 2
  circuit_enabled: boolean;
  daily_budget_usd: number;
}
/** 读 system_config 的键值（value 为 jsonb 解析后的值）。由调用方注入（Supabase service_role / 测试内存）。 */
export interface ConfigSource {
  getAll(): Promise<Record<string, unknown>>;
}

export function buildConfig(raw: Record<string, unknown>): GatewayConfig {
  const routes = { ...DEFAULT_ROUTES };
  const embed_routes: Record<EmbedScene, EmbedRoute> = {
    embedding: { ...DEFAULT_EMBED_ROUTES.embedding },
  };
  const over = raw['model_routes'];
  if (over && typeof over === 'object') {
    for (const [scene, r] of Object.entries(over as Record<string, Partial<Route>>)) {
      if (scene in routes && r && typeof r === 'object') {
        const base = routes[scene as ChatScene];
        routes[scene as ChatScene] = { ...base, ...r };
      }
    }
  }
  const tmo = raw['llm_timeout_ms'];
  if (tmo && typeof tmo === 'object') {
    for (const [scene, ms] of Object.entries(tmo as Record<string, unknown>)) {
      if (typeof ms !== 'number' || ms <= 0) continue;
      if (scene in routes)
        routes[scene as ChatScene] = { ...routes[scene as ChatScene], timeout_ms: ms };
      if (scene in embed_routes)
        embed_routes[scene as EmbedScene] = {
          ...embed_routes[scene as EmbedScene],
          timeout_ms: ms,
        };
    }
  }
  const prices = { ...DEFAULT_PRICES };
  const embed_prices = { ...DEFAULT_EMBED_PRICES };
  const pt = raw['price_table'] as Record<string, unknown> | undefined;
  if (pt) {
    for (const m of ['grok-4.3', 'grok-4.7'] as ModelId[]) {
      const p = pt[m] as { in?: number; cached?: number; out?: number } | undefined;
      if (p && typeof p.in === 'number' && typeof p.out === 'number')
        prices[m] = { in: p.in, out: p.out, cached: p.cached ?? prices[m].cached };
    }
    const ep = pt['xai:v1@1024'] as { in?: number } | undefined;
    if (ep && typeof ep.in === 'number') embed_prices['xai:v1@1024'] = { in: ep.in };
    for (const [key, raw] of Object.entries(pt)) {
      if (!isProviderModelKey(key) || !isChatPrice(raw)) continue;
      prices[key] = { in: raw.in, cached: raw.cached, out: raw.out };
    }
  }
  const num = (v: unknown, d: number) =>
    typeof v === 'number' ? v : typeof v === 'string' && v !== '' && !isNaN(+v) ? +v : d;
  const bool = (v: unknown) => v === true || v === 'true';
  return {
    routes,
    embed_routes,
    prices,
    embed_prices,
    max_retries: Math.max(0, Math.min(2, num(raw['llm_max_retries'], 2))),
    circuit_enabled: bool(raw['circuit_enabled']),
    daily_budget_usd: num(raw['daily_budget_usd'], 15),
  };
}

/** 本实例内所有配置缓存的清除函数（测试钩子 12 flush_cache=true 时调用）。 */
const cacheInvalidators = new Set<() => void>();
export function registerConfigCache(fn: () => void): () => void {
  cacheInvalidators.add(fn);
  return () => cacheInvalidators.delete(fn);
}
/** 立即清空本实例的全部配置缓存（含 LLM 网关 5 秒缓存）。Vercel 多实例下其他实例仍最多 5 秒延迟。 */
export function invalidateConfigCaches(): void {
  for (const f of cacheInvalidators) f();
}
export const DEFAULT_CONFIG_TTL_MS = 5_000;

/** 带 TTL 的配置缓存：标准 5 秒（技术方案钩子 12）；AC-16-1 的 60 秒只是验收上限，构造时也不允许超过。 */
export class ConfigProvider {
  private cache?: { at: number; cfg: GatewayConfig };
  private readonly ttl: number;
  constructor(
    private src: ConfigSource,
    ttlMs = DEFAULT_CONFIG_TTL_MS,
    private now: () => number = Date.now,
  ) {
    this.ttl = Math.min(Math.max(0, ttlMs), 60_000);
    registerConfigCache(() => this.invalidate());
  }
  async get(): Promise<GatewayConfig> {
    const t = this.now();
    if (this.cache && t - this.cache.at < this.ttl) return this.cache.cfg;
    const cfg = buildConfig(await this.src.getAll());
    this.cache = { at: t, cfg };
    return cfg;
  }
  invalidate(): void {
    this.cache = undefined;
  }
}
export class StaticConfigSource implements ConfigSource {
  constructor(public values: Record<string, unknown> = {}) {}
  async getAll() {
    return { ...this.values };
  }
}
