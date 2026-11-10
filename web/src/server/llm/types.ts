export type ChatScene =
  | 'qa'
  | 'chat'
  | 'reading'
  | 'title'
  | 'organize'
  | 'job_analyze'
  | 'job_match'
  | 'job_plan'
  | 'job_questions'
  | 'ppt_outline'
  | 'ppt_content';
/** 向量场景。小写字面量，与对话场景一样进 Scene。 */
export type EmbedScene = 'embedding';
export type Scene = ChatScene | EmbedScene;
/**
 * 对话模型名。xAI 标准档 / 强档仍是 grok-4.3 / grok-4.7。
 * 其他提供方用实际模型名；计价键见 cost.ts（xAI 裸名，其余 `provider:model`）。
 */
export type ModelId = string;
/** 一期向量模型（system_config.embedding_model）。输出维度固定 1024。 */
export type EmbeddingModelId = 'xai:v1@1024';
export type Reasoning = 'low' | 'medium' | 'high';
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface Usage {
  tokens_in: number;
  tokens_cached: number;
  tokens_out: number;
}
export interface ProviderRequest {
  model: ModelId;
  reasoning: Reasoning;
  messages: ChatMessage[];
  max_tokens: number;
  json_schema?: unknown;
  signal: AbortSignal;
  scene: ChatScene;
  /** 对话路径传入的稳定幂等键。bridge 用它保证一问只入队一次。 */
  idempotency_key?: string;
}
export interface ProviderResult {
  content: string;
  usage: Usage;
}
export interface EmbedProviderRequest {
  model: EmbeddingModelId;
  texts: string[];
  /** 要求上游返回的维度，一期固定 1024。 */
  dimensions: number;
  signal: AbortSignal;
  scene: EmbedScene;
}
export interface EmbedProviderResult {
  vectors: number[][];
  usage: Usage;
}
export type StreamChunk = { type: 'delta'; text: string } | { type: 'done'; usage: Usage };
export interface LLMProvider {
  readonly name: string;
  chat(req: ProviderRequest): Promise<ProviderResult>;
  stream(req: ProviderRequest): AsyncIterable<StreamChunk>;
  embed(req: EmbedProviderRequest): Promise<EmbedProviderResult>;
}
export type ErrorCode = 'AI_UPSTREAM_ERROR' | 'AI_TIMEOUT' | 'AI_CIRCUIT_OPEN';
export class LLMError extends Error {
  constructor(
    public code: ErrorCode,
    public httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}
/** 上游单次失败的分类（内部用） */
export class UpstreamError extends Error {
  constructor(
    public kind: 'timeout' | '5xx' | '429' | '4xx' | 'malformed' | 'network',
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
  get retryable(): boolean {
    return ['timeout', '5xx', '429', 'network', 'malformed'].includes(this.kind);
  }
}
export interface CallContext {
  user_id?: string | null;
  job_card_id?: string | null;
  step?: 1 | 2 | 3 | null;
  counted?: boolean;
  redacted_count?: number;
}
/** 截止前留给收尾的余量。单次尝试超时 = min(路由超时, deadlineAt - now - 余量)。 */
export const REQUEST_DEADLINE_MARGIN_MS = 2_000;

/**
 * 没有 deadlineAt 时返回路由超时。
 * 剩余时间不大于余量时返回 null：调用方抛 AI_TIMEOUT，不发上游。
 */
export function attemptTimeoutMs(
  routeTimeoutMs: number,
  deadlineAt: number | undefined,
  now: number,
): number | null {
  if (typeof deadlineAt !== 'number' || !Number.isFinite(deadlineAt)) return routeTimeoutMs;
  const left = deadlineAt - now - REQUEST_DEADLINE_MARGIN_MS;
  if (!(left > 0) || !Number.isFinite(left)) return null;
  return Math.min(routeTimeoutMs, left);
}
/** embed 入参不合法（空数组 / 超过单批上限）。不打上游、不写 llm_call_log。 */
export class EmbedInputError extends Error {
  constructor(
    public reason: 'empty' | 'over_batch',
    message: string,
  ) {
    super(message);
    this.name = 'EmbedInputError';
  }
}
