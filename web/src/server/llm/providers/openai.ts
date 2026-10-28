import {
  UpstreamError,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
  type ModelId,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from '../types.js';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_MODEL_STANDARD = 'gpt-4.1-mini';
export const DEFAULT_OPENAI_MODEL_STRONG = 'gpt-4.1';
export const OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';
export const OPENAI_EMBEDDING_DIMENSIONS = 1024;
export function isOpenAIReasoningModel(model: string): boolean {
  return /^(?:o\d+|gpt-[5-9]\d*)(?:$|[-.])/i.test(model.trim());
}

function filled(value: string | undefined, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}
function asRec(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}
function choiceAt(raw: unknown): Record<string, unknown> | undefined {
  const choices = asRec(raw)?.['choices'];
  return Array.isArray(choices) ? asRec(choices[0]) : undefined;
}
export interface OpenAIProviderOptions {
  baseUrl?: string;
  modelStandard?: string;
  modelStrong?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}
export class OpenAIProvider implements LLMProvider {
  readonly name = 'openai';
  private readonly baseUrl: string;
  private readonly modelStandard: string;
  private readonly modelStrong: string;
  private readonly fetchImpl: typeof fetch;
  constructor(
    private apiKey: string,
    opts: OpenAIProviderOptions = {},
  ) {
    const env = opts.env ?? process.env;
    this.baseUrl = filled(
      opts.baseUrl,
      filled(env['OPENAI_BASE_URL'], DEFAULT_OPENAI_BASE_URL),
    ).replace(/\/+$/, '');
    this.modelStandard = filled(
      opts.modelStandard,
      filled(env['OPENAI_MODEL_STANDARD'], DEFAULT_OPENAI_MODEL_STANDARD),
    );
    this.modelStrong = filled(
      opts.modelStrong,
      filled(env['OPENAI_MODEL_STRONG'], DEFAULT_OPENAI_MODEL_STRONG),
    );
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }
  private raise(kind: UpstreamError['kind'], message: string, retryAfterMs?: number): never {
    const key = this.apiKey;
    const safe =
      key.length > 0 && message.includes(key) ? message.split(key).join('[redacted]') : message;
    throw new UpstreamError(kind, safe, retryAfterMs);
  }
  private modelFor(id: ModelId): string {
    return id === 'grok-4.3' ? this.modelStandard : this.modelStrong;
  }
  private chatBody(req: ProviderRequest, stream: boolean): string {
    const model = this.modelFor(req.model);
    const body: Record<string, unknown> = {
      model,
      messages: req.messages,
      max_tokens: req.max_tokens,
      stream,
    };
    if (isOpenAIReasoningModel(model)) body['reasoning_effort'] = req.reasoning;
    if (stream) body['stream_options'] = { include_usage: true };
    if (req.json_schema)
      body['response_format'] = { type: 'json_schema', json_schema: req.json_schema };
    return JSON.stringify(body);
  }
  private async request(path: string, body: string, signal: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        signal,
        body,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      });
    } catch {
      if (signal.aborted) this.raise('timeout', 'upstream timeout');
      this.raise('network', 'network error');
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      this.raise('429', 'rate limited', Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
    }
    if (res.status >= 500) this.raise('5xx', `upstream ${res.status}`);
    if (!res.ok) this.raise('4xx', `upstream ${res.status}`);
    return res;
  }
  private usage(u: unknown): Usage {
    const rec = asRec(u);
    const details = asRec(rec?.['prompt_tokens_details']);
    const n = (v: unknown) => (typeof v === 'number' ? v : 0);
    return {
      tokens_in: n(rec?.['prompt_tokens']),
      tokens_cached: n(details?.['cached_tokens']),
      tokens_out: n(rec?.['completion_tokens']),
    };
  }
  private async readJson(res: Response, signal: AbortSignal): Promise<unknown> {
    try {
      return (await res.json()) as unknown;
    } catch {
      if (signal.aborted) this.raise('timeout', 'upstream timeout');
      this.raise('malformed', 'bad body');
    }
  }
  async chat(req: ProviderRequest): Promise<ProviderResult> {
    const res = await this.request('/chat/completions', this.chatBody(req, false), req.signal);
    const raw = await this.readJson(res, req.signal);
    const content = asRec(asRec(choiceAt(raw))?.['message'])?.['content'];
    if (typeof content !== 'string') this.raise('malformed', 'no content');
    return { content, usage: this.usage(asRec(raw)?.['usage']) };
  }
  async *stream(req: ProviderRequest): AsyncIterable<StreamChunk> {
    const res = await this.request('/chat/completions', this.chatBody(req, true), req.signal);
    if (!res.body) this.raise('malformed', 'no body');
    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      if (req.signal.aborted) this.raise('timeout', 'upstream timeout');
      this.raise('network', 'stream error');
    }
    let usage: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
    for (const line of rawText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') {
        yield { type: 'done', usage };
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(data) as unknown;
      } catch {
        continue;
      }
      const usageRaw = asRec(raw)?.['usage'];
      if (usageRaw) usage = this.usage(usageRaw);
      const text = asRec(asRec(choiceAt(raw))?.['delta'])?.['content'];
      if (typeof text === 'string' && text) yield { type: 'delta', text };
    }
    yield { type: 'done', usage };
  }
  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    const res = await this.request(
      '/embeddings',
      JSON.stringify({
        model: OPENAI_EMBEDDING_MODEL,
        input: req.texts,
        dimensions: OPENAI_EMBEDDING_DIMENSIONS,
      }),
      req.signal,
    );
    const raw = await this.readJson(res, req.signal);
    const data = asRec(raw)?.['data'];
    if (!Array.isArray(data)) this.raise('malformed', 'no embeddings');
    const vectors: number[][] = new Array(req.texts.length);
    for (const item of data) {
      const rec = asRec(item);
      const index = rec?.['index'];
      const embedding = rec?.['embedding'];
      const okIndex =
        typeof index === 'number' &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < vectors.length;
      const okVec = Array.isArray(embedding) && embedding.every((n) => typeof n === 'number');
      if (!okIndex || !okVec) this.raise('malformed', 'bad embedding');
      vectors[index] = embedding as number[];
    }
    if (vectors.some((v) => !v)) this.raise('malformed', 'missing embedding');
    return { vectors, usage: this.usage(asRec(raw)?.['usage']) };
  }
}
