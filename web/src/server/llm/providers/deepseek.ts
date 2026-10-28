import {
  UpstreamError,
  type ChatMessage,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
  type ModelId,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from '../types.js';

export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
export const DEEPSEEK_DEFAULT_MODEL_STANDARD = 'deepseek-chat';
export const DEEPSEEK_DEFAULT_MODEL_STRONG = 'deepseek-reasoner';
const SCHEMA_HINT_LEAD = 'Respond with a JSON object matching this schema:';

export interface DeepSeekOptions {
  baseUrl?: string;
  modelStandard?: string;
  modelStrong?: string;
  fetchImpl?: typeof fetch;
  /** 缺省读 process.env。测试传 {}，避免吃到进程里的变量。 */
  env?: Record<string, string | undefined>;
}

function trim(v: string | undefined): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}
function pick(explicit: string | undefined, fromEnv: string | undefined, fallback: string): string {
  return trim(explicit) ?? trim(fromEnv) ?? fallback;
}
function asRec(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}
function choiceAt(raw: unknown): Record<string, unknown> | undefined {
  const choices = asRec(raw)?.['choices'];
  return Array.isArray(choices) ? asRec(choices[0]) : undefined;
}
function schemaText(schema: unknown): string {
  try {
    const text = JSON.stringify(schema);
    return typeof text === 'string' ? text : 'null';
  } catch {
    throw new UpstreamError('4xx', 'json_schema_not_serializable');
  }
}
/** 附在第一条 system 末尾。没有 system 时在开头插入一条。不改入参。 */
function withSchemaHint(messages: readonly ChatMessage[], schema: unknown): ChatMessage[] {
  const hint = `${SCHEMA_HINT_LEAD}\n${schemaText(schema)}`;
  const out = messages.map((m) => ({ role: m.role, content: m.content }));
  const index = out.findIndex((m) => m.role === 'system');
  if (index < 0) return [{ role: 'system', content: hint }, ...out];
  const current = out[index]!;
  const sep = current.content.length > 0 ? '\n\n' : '';
  out[index] = { role: 'system', content: `${current.content}${sep}${hint}` };
  return out;
}

/** 不注册。json_schema 改 json_object 并附在 system 末尾。不发 reasoning_effort。密钥不进错误。 */
export class DeepSeekProvider implements LLMProvider {
  readonly name = 'deepseek';
  private readonly baseUrl: string;
  private readonly modelStandard: string;
  private readonly modelStrong: string;
  private readonly fetchImpl: typeof fetch;
  constructor(
    private readonly apiKey: string,
    opts: DeepSeekOptions = {},
  ) {
    const env = opts.env ?? process.env;
    const base = pick(opts.baseUrl, env['DEEPSEEK_BASE_URL'], DEEPSEEK_DEFAULT_BASE_URL);
    const std = env['DEEPSEEK_MODEL_STANDARD'];
    const strong = env['DEEPSEEK_MODEL_STRONG'];
    this.baseUrl = base.replace(/\/+$/, '');
    this.modelStandard = pick(opts.modelStandard, std, DEEPSEEK_DEFAULT_MODEL_STANDARD);
    this.modelStrong = pick(opts.modelStrong, strong, DEEPSEEK_DEFAULT_MODEL_STRONG);
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }
  private modelName(model: ModelId): string {
    return model === 'grok-4.7' ? this.modelStrong : this.modelStandard;
  }
  private body(req: ProviderRequest, stream: boolean): string {
    const b: Record<string, unknown> = {
      model: this.modelName(req.model),
      messages: req.json_schema ? withSchemaHint(req.messages, req.json_schema) : req.messages,
      max_tokens: req.max_tokens,
      stream,
    };
    if (stream) b['stream_options'] = { include_usage: true };
    if (req.json_schema) b['response_format'] = { type: 'json_object' };
    return JSON.stringify(b);
  }
  private async request(body: string, signal: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        signal,
        body,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      });
    } catch {
      if (signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw new UpstreamError('network', 'network error');
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      const retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined;
      throw new UpstreamError('429', 'rate limited', retryAfterMs);
    }
    if (res.status >= 500) throw new UpstreamError('5xx', `upstream ${res.status}`);
    if (!res.ok) throw new UpstreamError('4xx', `upstream ${res.status}`);
    return res;
  }
  private usage(u: unknown): Usage {
    const rec = asRec(u);
    const details = asRec(rec?.['prompt_tokens_details']);
    const num = (v: unknown) => (typeof v === 'number' ? v : 0);
    const cached = details?.['cached_tokens'];
    return {
      tokens_in: num(rec?.['prompt_tokens']),
      tokens_cached: typeof cached === 'number' ? cached : num(rec?.['prompt_cache_hit_tokens']),
      tokens_out: num(rec?.['completion_tokens']),
    };
  }
  async chat(req: ProviderRequest): Promise<ProviderResult> {
    const res = await this.request(this.body(req, false), req.signal);
    let raw: unknown;
    try {
      raw = (await res.json()) as unknown;
    } catch {
      if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw new UpstreamError('malformed', 'bad body');
    }
    const content = asRec(asRec(choiceAt(raw))?.['message'])?.['content'];
    if (typeof content !== 'string') throw new UpstreamError('malformed', 'no content');
    return { content, usage: this.usage(asRec(raw)?.['usage']) };
  }
  async *stream(req: ProviderRequest): AsyncIterable<StreamChunk> {
    const res = await this.request(this.body(req, true), req.signal);
    if (!res.body) throw new UpstreamError('malformed', 'no body');
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let usage: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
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
      }
    } catch (e) {
      if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw e instanceof UpstreamError ? e : new UpstreamError('network', 'stream error');
    }
    yield { type: 'done', usage };
  }
  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    void req;
    throw new UpstreamError('4xx', 'embedding_not_supported');
  }
}
