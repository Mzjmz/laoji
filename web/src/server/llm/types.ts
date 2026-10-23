export type Scene =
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
export type ModelId = 'grok-4.3' | 'grok-4.7';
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
  scene: Scene;
}
export interface ProviderResult {
  content: string;
  usage: Usage;
}
export type StreamChunk = { type: 'delta'; text: string } | { type: 'done'; usage: Usage };
export interface LLMProvider {
  readonly name: string;
  chat(req: ProviderRequest): Promise<ProviderResult>;
  stream(req: ProviderRequest): AsyncIterable<StreamChunk>;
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
