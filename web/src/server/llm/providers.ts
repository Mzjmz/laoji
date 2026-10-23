import {
  UpstreamError,
  type LLMProvider,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from './types.js';

const estTokens = (s: string) => Math.max(1, Math.ceil(s.length / 2));

function asRec(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}
function choiceAt(raw: unknown): Record<string, unknown> | undefined {
  const choices = asRec(raw)?.['choices'];
  return Array.isArray(choices) ? asRec(choices[0]) : undefined;
}

export type MockFault = 'timeout' | '5xx' | 'malformed' | null;
export interface MockOptions {
  /** 按调用顺序返回的故障序列，用完后正常 */
  faults?: MockFault[];
  reply?: (req: ProviderRequest) => string;
  usage?: Partial<Usage>;
}
export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  calls: ProviderRequest[] = [];
  constructor(private opts: MockOptions = {}) {}
  private fault(): MockFault {
    return this.opts.faults?.shift() ?? null;
  }
  private async hang(signal: AbortSignal): Promise<never> {
    return new Promise((_, rej) => {
      const onAbort = () => rej(new UpstreamError('timeout', 'mock timeout'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  private usageFor(req: ProviderRequest, out: string): Usage {
    return {
      tokens_in:
        this.opts.usage?.tokens_in ?? estTokens(req.messages.map((m) => m.content).join('')),
      tokens_cached: this.opts.usage?.tokens_cached ?? 0,
      tokens_out: this.opts.usage?.tokens_out ?? estTokens(out),
    };
  }
  private reply(req: ProviderRequest) {
    return (
      this.opts.reply?.(req) ?? JSON.stringify({ mock: true, scene: req.scene, model: req.model })
    );
  }
  async chat(req: ProviderRequest): Promise<ProviderResult> {
    this.calls.push(req);
    const f = this.fault();
    if (f === 'timeout') return this.hang(req.signal);
    if (f === '5xx') throw new UpstreamError('5xx', 'mock 500');
    const content = f === 'malformed' ? '{not json' : this.reply(req);
    return { content, usage: this.usageFor(req, content) };
  }
  async *stream(req: ProviderRequest): AsyncIterable<StreamChunk> {
    this.calls.push(req);
    const f = this.fault();
    if (f === 'timeout') await this.hang(req.signal);
    if (f === '5xx') throw new UpstreamError('5xx', 'mock 500');
    const content = this.reply(req);
    for (const part of content.match(/.{1,8}/gs) ?? []) yield { type: 'delta', text: part };
    yield { type: 'done', usage: this.usageFor(req, content) };
  }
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
  private async post(req: ProviderRequest, stream: boolean): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: req.signal,
        body: this.body(req, stream),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      });
    } catch {
      if (req.signal.aborted) throw new UpstreamError('timeout', 'upstream timeout');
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
}

/** 环境变量选 provider：无 XAI_API_KEY 或 LLM_MODE=mock → Mock（旧变量 LLM=mock 已按架构师决定删除）。 */
export function providerFromEnv(
  env: Record<string, string | undefined> = process.env,
): LLMProvider {
  const mode = env['LLM_MODE'];
  const key = env['XAI_API_KEY'];
  if (!key || mode === 'mock') return new MockProvider();
  return new XaiProvider(key, env['XAI_BASE_URL'] || undefined);
}
