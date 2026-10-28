import { isNonProdAppEnv } from '../testConfig/env.js';
import { resolveProviders } from './registry.js';
import { XaiProvider } from './providers/xai.js';
import {
  UpstreamError,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from './types.js';

const estTokens = (s: string) => Math.max(1, Math.ceil(s.length / 2));

export { XaiProvider };

export type MockFault = 'timeout' | '5xx' | 'malformed' | null;
export interface MockOptions {
  /** 按调用顺序返回的故障序列（chat / stream / embed 共用），用完后正常 */
  faults?: MockFault[];
  reply?: (req: ProviderRequest) => string;
  usage?: Partial<Usage>;
  /** embed 返回的维度。默认用请求里的 dimensions；测维度不符时改小。 */
  embedDim?: number;
}
export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  calls: ProviderRequest[] = [];
  embedCalls: EmbedProviderRequest[] = [];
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
  private fakeVector(text: string, dim: number): number[] {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    const v = new Array<number>(dim);
    for (let i = 0; i < dim; i++) {
      h = Math.imul(h ^ (i + 1), 16777619);
      v[i] = ((h >>> 0) % 2000) / 1000 - 1;
    }
    return v;
  }
  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    this.embedCalls.push(req);
    const f = this.fault();
    if (f === 'timeout') return this.hang(req.signal);
    if (f === '5xx') throw new UpstreamError('5xx', 'mock 500');
    const dim = f === 'malformed' ? 1 : (this.opts.embedDim ?? req.dimensions);
    return {
      vectors: req.texts.map((t) => this.fakeVector(t, dim)),
      usage: {
        tokens_in: this.opts.usage?.tokens_in ?? estTokens(req.texts.join('')),
        tokens_cached: this.opts.usage?.tokens_cached ?? 0,
        tokens_out: this.opts.usage?.tokens_out ?? 0,
      },
    };
  }
}

/**
 * 环境变量选 provider。生产判定用 isNonProdAppEnv（APP_ENV 恰好 staging/dev 且 VERCEL_ENV 不是 production
 * 才算非生产；未设、prod、production、拼错一律按生产）。NODE_ENV 不参与。
 * 生产缺少可用的 XAI_API_KEY（空串或空白也算缺）时立即抛错，不退回 Mock。
 * dev/test/CI 无 key，或显式 LLM_MODE=mock，走 Mock。旧变量 LLM=mock 已删除。
 * 密钥只放在 XaiProvider 请求头，不进日志、错误信息或测试。
 */
export function xaiFromEnv(env: Record<string, string | undefined> = process.env): LLMProvider {
  const raw = env['XAI_API_KEY'];
  const key = typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;
  if (!isNonProdAppEnv(env) && !key) {
    console.error(JSON.stringify({ code: 'INTERNAL_ERROR', reason: 'xai_api_key_missing' }));
    throw new Error('生产环境必须设置 XAI_API_KEY');
  }
  if (!key || env['LLM_MODE'] === 'mock') return new MockProvider();
  return new XaiProvider(key, env['XAI_BASE_URL'] || undefined);
}

export function providerFromEnv(
  env: Record<string, string | undefined> = process.env,
): LLMProvider {
  return resolveProviders(env).chat;
}
