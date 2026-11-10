// 不注册。进程内 enqueue，5→15 秒轮询。只在 15 分钟总时限或 req.signal（显式停止）时 cancel。不启动 worker。
import {
  BRIDGE_POLL_MAX_SECONDS,
  BRIDGE_POLL_MIN_SECONDS,
  BRIDGE_TOTAL_LIMIT_MS,
  BridgePayloadError,
  BridgeStoppedError,
  findBridgePii,
  type BridgeEnqueue,
  type BridgeJob,
  type BridgeKind,
  type BridgeRepo,
} from '../../bridge/repo.js';
import {
  UpstreamError,
  type ChatScene,
  type EmbedProviderRequest,
  type EmbedProviderResult,
  type LLMProvider,
  type ProviderRequest,
  type ProviderResult,
  type StreamChunk,
  type Usage,
} from '../types.js';

export type BridgeChatRepo = Pick<BridgeRepo, 'enqueue' | 'cancel'>;
export interface BridgeProviderOptions {
  repo: BridgeChatRepo;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  deadlineAt?: number;
}
const ZERO: Usage = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };

const JOB_SCENES = new Set<ChatScene>(['job_analyze', 'job_match', 'job_plan', 'job_questions']);
export function bridgeKind(scene: ChatScene): BridgeKind | null {
  if (scene === 'organize') return 'organize';
  if (scene === 'qa') return 'qa';
  if (scene === 'chat') return 'chat';
  if (scene === 'ppt_outline' || scene === 'ppt_content') return 'ppt';
  return JOB_SCENES.has(scene) ? 'jobprep' : null;
}
/** 第 0 次 5 秒，之后每次加 1 秒，到 15 秒封顶。 */
export function bridgeBackoffSeconds(step: number): number {
  return Math.min(BRIDGE_POLL_MAX_SECONDS, BRIDGE_POLL_MIN_SECONDS + Math.max(0, step));
}
function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new UpstreamError('timeout', 'upstream timeout'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UpstreamError('timeout', 'upstream timeout'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
function rec(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}
function keyOf(req: ProviderRequest): string {
  const value = req.idempotency_key?.trim();
  return value ? value : crypto.randomUUID();
}
/** 只放本次请求。调用方已按 F09 脱敏；命中手机、邮箱、身份证则不入队。qa / chat 不带 json_schema。 */
function payloadOf(req: ProviderRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    scene: req.scene,
    model: req.model,
    reasoning: req.reasoning,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: req.max_tokens,
  };
  const kind = bridgeKind(req.scene);
  if (kind !== 'qa' && kind !== 'chat') payload.json_schema = req.json_schema ?? null;
  return payload;
}
function open(row: BridgeJob): boolean {
  return row.status === 'queued' || row.status === 'running';
}
function resultOf(result: unknown): ProviderResult {
  if (typeof result === 'string') return { content: result, usage: { ...ZERO } };
  const content = rec(result)?.['content'];
  if (typeof content !== 'string') throw new UpstreamError('malformed', 'no content');
  const usage = rec(rec(result)?.['usage']);
  const n = (key: string) => {
    const raw = usage?.[key];
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  };
  return {
    content,
    usage: {
      tokens_in: n('tokens_in'),
      tokens_cached: n('tokens_cached'),
      tokens_out: n('tokens_out'),
    },
  };
}

/** 轮询用同一幂等键再次 enqueue。重复入队返回已有行。 */
export class BridgeProvider implements LLMProvider {
  readonly name = 'bridge';
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  constructor(private readonly opts: BridgeProviderOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? sleepMs;
  }
  async chat(req: ProviderRequest): Promise<ProviderResult> {
    const kind = bridgeKind(req.scene);
    if (!kind) throw new UpstreamError('4xx', 'bridge_scene_unsupported');
    const payload = payloadOf(req);
    if (findBridgePii(payload)) throw new UpstreamError('4xx', 'bridge_payload_rejected');
    const start = this.now();
    // 场景 timeout_ms 与请求 deadline 不缩短这次等待。Grok Build 常要数分钟，截止只用总时限。页断开也不取消。
    const end = start + BRIDGE_TOTAL_LIMIT_MS;
    if (req.signal.aborted) throw new UpstreamError('timeout', 'user stop');
    const input: BridgeEnqueue = { idempotency_key: keyOf(req), kind, payload_redacted: payload };
    let row = await this.put(input);
    for (let step = 0; open(row); step += 1) {
      if (req.signal.aborted) {
        await this.stop(row.id);
        throw new UpstreamError('timeout', 'user stop');
      }
      const left = end - this.now();
      if (!(left > 0)) {
        await this.stop(row.id);
        throw new UpstreamError('timeout', 'upstream timeout');
      }
      try {
        await this.sleep(Math.min(bridgeBackoffSeconds(step) * 1000, left), req.signal);
      } catch (error) {
        if (!(error instanceof UpstreamError) || error.kind !== 'timeout') throw error;
        if (open(row)) await this.stop(row.id);
        if (req.signal.aborted) throw new UpstreamError('timeout', 'user stop');
        throw error;
      }
      row = await this.put(input);
      if (req.signal.aborted && open(row)) {
        await this.stop(row.id);
        throw new UpstreamError('timeout', 'user stop');
      }
      if (this.now() >= end && open(row)) {
        await this.stop(row.id);
        throw new UpstreamError('timeout', 'upstream timeout');
      }
    }
    if (row.status === 'succeeded') return resultOf(row.result);
    if (row.status === 'failed') throw new UpstreamError('5xx', 'bridge failed');
    if (row.status === 'cancelled') throw new UpstreamError('timeout', 'user stop');
    throw new UpstreamError('timeout', 'upstream timeout');
  }
  async *stream(req: ProviderRequest): AsyncIterable<StreamChunk> {
    const result = await this.chat(req);
    yield { type: 'delta', text: result.content };
    yield { type: 'done', usage: result.usage };
  }
  async embed(req: EmbedProviderRequest): Promise<EmbedProviderResult> {
    void req;
    throw new UpstreamError('4xx', 'embedding_not_supported');
  }
  private async put(input: BridgeEnqueue): Promise<BridgeJob> {
    try {
      return await this.opts.repo.enqueue(input);
    } catch (error) {
      if (error instanceof BridgeStoppedError) throw new UpstreamError('timeout', 'user stop');
      if (error instanceof BridgePayloadError) {
        throw new UpstreamError('4xx', 'bridge_payload_rejected');
      }
      throw error;
    }
  }
  private async stop(id: string): Promise<void> {
    try {
      await this.opts.repo.cancel(id);
    } catch {
      // 取消失败不改变超时分类。
    }
  }
}
