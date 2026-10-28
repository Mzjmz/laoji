import { embeddingUpstream } from '../config.js';
import {
  UpstreamError,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from '../types.js';

function asRec(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}
function choiceAt(raw: unknown): Record<string, unknown> | undefined {
  const choices = asRec(raw)?.['choices'];
  return Array.isArray(choices) ? asRec(choices[0]) : undefined;
}

/** xAI（OpenAI 兼容 /v1/chat/completions）。密钥只在请求头里使用，不进日志、不进错误信息。 */
export class XaiProvider implements LLMProvider {
  readonly name = 'xai';
  constructor(
    private apiKey: string,
    private baseUrl = 'https://api.x.ai/v1',
    private fetchImpl: typeof fetch = fetch,
  ) {}
  private body(req: ProviderRequest, stream: boolean) {
    const b: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      max_tokens: req.max_tokens,
      reasoning_effort: req.reasoning,
      stream,
    };
    if (stream) b['stream_options'] = { include_usage: true };
    if (req.json_schema)
      b['response_format'] = { type: 'json_schema', json_schema: req.json_schema };
    return JSON.stringify(b);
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
      if (signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw new UpstreamError('network', 'network error');
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      throw new UpstreamError(
        '429',
        'rate limited',
        Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined,
      );
    }
    if (res.status >= 500) throw new UpstreamError('5xx', `upstream ${res.status}`);
    if (!res.ok) throw new UpstreamError('4xx', `upstream ${res.status}`);
    return res;
  }
  private async post(req: ProviderRequest, stream: boolean): Promise<Response> {
    return this.request('/chat/completions', this.body(req, stream), req.signal);
  }
  private usage(u: unknown): Usage {
    const rec = asRec(u);
    const details = asRec(rec?.['prompt_tokens_details']);
    const num = (v: unknown) => (typeof v === 'number' ? v : 0);
    return {
      tokens_in: num(rec?.['prompt_tokens']),
      tokens_cached: num(details?.['cached_tokens']),
      tokens_out: num(rec?.['completion_tokens']),
    };
  }
  async chat(req: ProviderRequest): Promise<ProviderResult> {
    const res = await this.post(req, false);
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
    const res = await this.post(req, true);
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
          const t = asRec(asRec(choiceAt(raw))?.['delta'])?.['content'];
          if (typeof t === 'string' && t) yield { type: 'delta', text: t };
        }
      }
    } catch (e) {
      if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw e instanceof UpstreamError ? e : new UpstreamError('network', 'stream error');
    }
    yield { type: 'done', usage };
  }
  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    const spec = embeddingUpstream(req.model);
    const res = await this.request(
      '/embeddings',
      JSON.stringify({
        model: spec.model,
        input: req.texts,
        dimensions: spec.dimensions,
      }),
      req.signal,
    );
    let raw: unknown;
    try {
      raw = (await res.json()) as unknown;
    } catch {
      if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
      throw new UpstreamError('malformed', 'bad body');
    }
    const data = asRec(raw)?.['data'];
    if (!Array.isArray(data)) throw new UpstreamError('malformed', 'no embeddings');
    const vectors: number[][] = new Array(req.texts.length);
    for (const item of data) {
      const rec = asRec(item);
      const index = rec?.['index'];
      const embedding = rec?.['embedding'];
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= vectors.length ||
        !Array.isArray(embedding) ||
        embedding.some((n) => typeof n !== 'number')
      )
        throw new UpstreamError('malformed', 'bad embedding');
      vectors[index] = embedding as number[];
    }
    if (vectors.some((v) => !v)) throw new UpstreamError('malformed', 'missing embedding');
    return { vectors, usage: this.usage(asRec(raw)?.['usage']) };
  }
}
