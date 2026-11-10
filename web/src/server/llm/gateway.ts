import { BRIDGE_TOTAL_LIMIT_MS } from '../bridge/repo.js';
import { ConfigProvider, EMBEDDING_DIM, type GatewayConfig } from './config.js';
import { calcCost, calcEmbedCost } from './cost.js';
import type { EventWriter, LlmCallLogWriter } from './log.js';
import { faultFromEnv } from './testHooks.js';
import {
  EmbedInputError,
  LLMError,
  REQUEST_DEADLINE_MARGIN_MS,
  UpstreamError,
  attemptTimeoutMs,
  type CallContext,
  type ChatMessage,
  type ChatScene,
  type EmbedScene,
  type EmbeddingModelId,
  type LLMProvider,
  type ModelId,
  type ProviderRequest,
  type Reasoning,
  type Scene,
  type StreamChunk,
  type Usage,
} from './types.js';

export interface GatewayRequest extends CallContext {
  scene: ChatScene;
  messages: ChatMessage[];
  reasoning?: Reasoning;
  json_schema?: unknown;
  /** 结构化输出时校验内容是否合法 JSON，不合法按 malformed 处理（可重试/降级） */
  expect_json?: boolean;
  signal?: AbortSignal;
  /** bridge 只在这个信号上取消。页面断开用 signal，不会取消已入队的任务。 */
  userStop?: AbortSignal;
  /** 一问一任务。对话路径传入用户消息 id，bridge 轮询复用同一行。 */
  idempotency_key?: string;
  /**
   * 绝对截止（epoch ms）。单次尝试超时见 attemptTimeoutMs。
   * 余量不够则抛 AI_TIMEOUT，不发上游，llm_call_log.error 记 timeout。
   * bridge 路由不使用这份截止。
   */
  deadlineAt?: number;
}
export interface GatewayResult {
  content: string;
  model: ModelId;
  attempts: number;
  usage: Usage;
  cost_usd: number;
}
export interface EmbedCallOptions extends CallContext {
  signal?: AbortSignal;
}
export interface EmbedGatewayResult {
  vectors: number[][];
  model: EmbeddingModelId;
  attempts: number;
  usage: Usage;
  cost_usd: number;
}
export interface GatewayDeps {
  provider: LLMProvider;
  /** 未传时 embed 用 provider。 */
  embedProvider?: LLMProvider;
  config: ConfigProvider;
  log: LlmCallLogWriter;
  /** 熔断时写 event（llm_circuit_open），不写 llm_call_log；不传则不记 */
  events?: EventWriter;
  /** 熔断事件节流间隔，默认 5 分钟 */
  circuitEventIntervalMs?: number;
  env?: Record<string, string | undefined>;
  sleep?: (ms: number) => Promise<void>;
  /** 退避基数，默认 1000ms（1s、2s + 抖动） */
  backoffBaseMs?: number;
  /** 覆盖默认超时（测试用） */
  timeoutMsOverride?: number;
  now?: () => number;
}

/** grok-4.7 一律 low；4.3 默认 low，只允许显式传入的值。 */
export function enforceReasoning(model: ModelId, requested?: Reasoning): Reasoning {
  if (model === 'grok-4.7') return 'low';
  return requested ?? 'low';
}

interface Attempt {
  model: ModelId;
  n: number;
}
/** 按技术方案 §6 生成调用计划：4.3 同模型重试；4.7 首败→降级 4.3→4.3 再退避一次。 */
export function planAttempts(
  primary: ModelId,
  fallback: ModelId | undefined,
  maxRetries: number,
): Attempt[] {
  const plan: Attempt[] = [{ model: primary, n: 1 }];
  for (let i = 1; i <= maxRetries; i++)
    plan.push({ model: primary === 'grok-4.7' ? (fallback ?? 'grok-4.3') : primary, n: i + 1 });
  return plan;
}

/** 条数对齐、每一维有限且长度等于要求。维度不符视为 malformed（可重试，与 expect_json 一致）。 */
function vectorsMatch(vectors: number[][], n: number, dim: number): boolean {
  if (vectors.length !== n) return false;
  return vectors.every(
    (v) => v.length === dim && v.every((x) => typeof x === 'number' && Number.isFinite(x)),
  );
}

export class LLMGateway {
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  constructor(private d: GatewayDeps) {
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = d.now ?? Date.now;
  }

  private async preflight(): Promise<GatewayConfig> {
    const cfg = await this.d.config.get();
    await this.assertCircuit(cfg);
    return cfg;
  }

  /** 熔断在调用前判断。打开时抛 AI_CIRCUIT_OPEN，不写 llm_call_log。 */
  private async assertCircuit(cfg: GatewayConfig): Promise<void> {
    if (!cfg.circuit_enabled) return;
    const spent = await this.d.log.todaySpendUsd();
    if (spent >= cfg.daily_budget_usd) {
      await this.recordCircuitOpen(spent, cfg.daily_budget_usd);
      throw new LLMError('AI_CIRCUIT_OPEN', 503, 'daily budget circuit open');
    }
  }

  private lastCircuitEvent?: { day: string; at: number };
  /** 节流：同一上海自然日内每 interval（默认 5 分钟）最多 1 条；跨日立即可再记。写失败不影响熔断返回。 */
  private async recordCircuitOpen(spent: number, budget: number) {
    if (!this.d.events) return;
    const t = this.now();
    const day = new Date(t + 8 * 3600_000).toISOString().slice(0, 10);
    const iv = this.d.circuitEventIntervalMs ?? 5 * 60_000;
    const last = this.lastCircuitEvent;
    if (last && last.day === day && t - last.at < iv) return;
    this.lastCircuitEvent = { day, at: t };
    try {
      await this.d.events.write('llm_circuit_open', {
        spent_usd: Math.round(spent * 1e4) / 1e4,
        budget_usd: budget,
        day,
      });
    } catch {
      /* 记录失败不影响熔断 */
    }
  }

  private backoff(
    attemptIdx: number,
    err: UpstreamError,
    prevModel: string,
    nextModel: string,
  ): number {
    if (prevModel !== nextModel) return 0; // 降级立即切换
    if (err.retryAfterMs) return err.retryAfterMs;
    const base = this.d.backoffBaseMs ?? 1000;
    return base * 2 ** Math.max(0, attemptIdx - 1) * (0.8 + Math.random() * 0.4);
  }

  private baseReq(
    r: GatewayRequest,
    model: ModelId,
    cfg: GatewayConfig,
    signal: AbortSignal,
  ): ProviderRequest {
    const route = cfg.routes[r.scene];
    return {
      model,
      reasoning: enforceReasoning(model, r.reasoning),
      messages: r.messages,
      max_tokens: route.max_tokens,
      json_schema: r.json_schema,
      signal,
      scene: r.scene,
      ...(r.idempotency_key ? { idempotency_key: r.idempotency_key } : {}),
    };
  }

  private async log(
    r: GatewayRequest,
    cfg: GatewayConfig,
    model: ModelId,
    n: number,
    usage: Usage,
    latency: number,
    ok: boolean,
    error: string | null,
  ) {
    await this.d.log.write({
      user_id: r.user_id ?? null,
      job_card_id: r.job_card_id ?? null,
      scene: r.scene,
      step: r.step ?? null,
      model,
      reasoning: enforceReasoning(model, r.reasoning),
      ...usage,
      cost_usd: calcCost(model, usage, cfg.prices, this.d.events),
      latency_ms: latency,
      ok,
      // 失败或中断不计次。记录里的 counted 必须是 false，不能沿用调用前的预留值。
      counted: ok ? (r.counted ?? false) : false,
      redacted_count: r.redacted_count ?? 0,
      attempt: n,
      error,
    });
  }

  private provider(scene: Scene, base: LLMProvider = this.d.provider): LLMProvider {
    const fault = faultFromEnv(scene, this.d.env ?? process.env);
    if (!fault) return base;
    // 测试钩子：包一层，每次调用都注入故障
    const inner = base;
    const inject = async (signal: AbortSignal) => {
      if (fault === '5xx') throw new UpstreamError('5xx', 'hook 5xx');
      if (fault === 'timeout')
        await new Promise<never>((_, rej) =>
          signal.aborted
            ? rej(new UpstreamError('timeout', 'hook timeout'))
            : signal.addEventListener(
                'abort',
                () => rej(new UpstreamError('timeout', 'hook timeout')),
                { once: true },
              ),
        );
    };
    return {
      name: `${inner.name}+fault`,
      chat: async (req) => {
        await inject(req.signal);
        if (fault === 'malformed')
          return { content: '{not json', usage: { tokens_in: 1, tokens_cached: 0, tokens_out: 1 } };
        return inner.chat(req);
      },
      stream: async function* (req) {
        await inject(req.signal);
        yield* inner.stream(req);
      },
      embed: async (req) => {
        await inject(req.signal);
        if (fault === 'malformed')
          return {
            vectors: req.texts.map(() => [0]),
            usage: { tokens_in: 1, tokens_cached: 0, tokens_out: 0 },
          };
        return inner.embed(req);
      },
    };
  }

  private timeoutCtl(ms: number, outer?: AbortSignal) {
    const ctl = new AbortController();
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, ms);
    const onOuter = () => ctl.abort();
    if (outer?.aborted) ctl.abort();
    else outer?.addEventListener('abort', onOuter, { once: true });
    return {
      signal: ctl.signal,
      /** 只有场景计时器触发才是超时。调用方 abort 也会中止上游，但 timedOut 仍为 false。 */
      timedOut: () => timedOut,
      /** 首字已到就停超时。调用方 abort 必须继续传到上游，不能在这里摘掉。 */
      clearTimer: () => {
        clearTimeout(t);
      },
      done: () => {
        clearTimeout(t);
        outer?.removeEventListener('abort', onOuter);
      },
    };
  }

  private isBridge(provider: LLMProvider): boolean {
    return provider.name === 'bridge' || provider.name.startsWith('bridge+');
  }

  /** 不跟场景超时，也不跟页面断开。只有 userStop 会中止传给 bridge 的信号。 */
  private bridgeCtl(stop?: AbortSignal) {
    const ctl = new AbortController();
    const onStop = () => ctl.abort();
    if (stop?.aborted) ctl.abort();
    else stop?.addEventListener('abort', onStop, { once: true });
    return {
      signal: ctl.signal,
      timedOut: () => false,
      clearTimer: () => {},
      done: () => stop?.removeEventListener('abort', onStop),
    };
  }

  /** 调用方断开记 client_abort。场景计时器触发仍用上游分类。 */
  private loggedKind(err: UpstreamError, timedOut: boolean, callerAborted: boolean): string {
    if (callerAborted && !timedOut) return 'client_abort';
    return err.kind;
  }

  /** 场景超时 → timeout；调用方中止或其它失败 → 保持上游分类，未分类的按 network。 */
  private asUpstream(e: unknown, timedOut: boolean, callerAborted: boolean): UpstreamError {
    if (e instanceof UpstreamError) {
      if (e.kind === 'timeout' && callerAborted && !timedOut)
        return new UpstreamError('network', 'client abort');
      return e;
    }
    if (timedOut) return new UpstreamError('timeout', 'model timeout');
    return new UpstreamError('network', 'provider error');
  }

  /** 没有用户键时给 bridge 补一条只属于这次调用的幂等键，取消接口靠它认领。 */
  private bridgeKey(r: GatewayRequest): void {
    if (r.idempotency_key?.trim() || !r.user_id) return;
    const scope = r.job_card_id ? `c:${r.job_card_id}:s:${r.step ?? 0}` : `k:${r.scene}`;
    r.idempotency_key = `u:${r.user_id}:${scope}:${crypto.randomUUID()}`;
  }

  private toFinal(err: unknown): LLMError {
    if (err instanceof LLMError) return err;
    if (err instanceof UpstreamError && err.kind === 'timeout') {
      const message = err.message === 'user stop' ? 'user stop' : 'model timeout';
      return new LLMError('AI_TIMEOUT', 504, message);
    }
    return new LLMError('AI_UPSTREAM_ERROR', 502, 'model upstream error');
  }

  private async logTimeout(r: GatewayRequest, cfg: GatewayConfig, model: ModelId, n: number) {
    await this.log(
      r,
      cfg,
      model,
      n,
      { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
      0,
      false,
      'timeout',
    );
  }

  /** 没有截止时原样等待。余量已尽则返回 null，调用方不发上游。 */
  private capWait(deadlineAt: number | undefined, waitMs: number): number | null {
    if (deadlineAt == null || !Number.isFinite(deadlineAt)) return waitMs;
    const room = deadlineAt - this.now() - REQUEST_DEADLINE_MARGIN_MS;
    if (!(room > 0)) return null;
    return Math.min(waitMs, room);
  }

  /**
   * 退避不超过截止前的余量。余量不够写 timeout 并抛 AI_TIMEOUT，不调用上游。
   * 够则返回这一次的超时：min(路由超时, deadlineAt - now - 2s)。
   */
  private async prepareAttempt(
    r: GatewayRequest,
    cfg: GatewayConfig,
    model: ModelId,
    n: number,
    routeTimeoutMs: number,
    waitMs: number | null,
  ): Promise<number> {
    if (waitMs != null) {
      const capped = this.capWait(r.deadlineAt, waitMs);
      if (capped == null) {
        await this.logTimeout(r, cfg, model, n);
        throw new LLMError('AI_TIMEOUT', 504, 'model timeout');
      }
      if (capped > 0) await this.sleep(capped);
    }
    const timeoutMs = attemptTimeoutMs(routeTimeoutMs, r.deadlineAt, this.now());
    if (timeoutMs == null) {
      await this.logTimeout(r, cfg, model, n);
      throw new LLMError('AI_TIMEOUT', 504, 'model timeout');
    }
    return timeoutMs;
  }

  /**
   * 桥接等待用 BRIDGE_TOTAL_LIMIT_MS，场景 timeout_ms 不缩短。
   * timeoutMsOverride 仍覆盖，只给测试用。
   */
  private providerWaitMs(sceneTimeoutMs: number): number {
    if (this.d.timeoutMsOverride != null) return this.d.timeoutMsOverride;
    return this.d.provider.name === 'bridge' ? BRIDGE_TOTAL_LIMIT_MS : sceneTimeoutMs;
  }

  async chat(r: GatewayRequest): Promise<GatewayResult> {
    const cfg = await this.preflight();
    const route = cfg.routes[r.scene];
    const provider = this.provider(r.scene);
    const bridge = this.isBridge(provider);
    if (bridge) this.bridgeKey(r);
    const plan = planAttempts(route.model, route.fallback, bridge ? 0 : cfg.max_retries);
    const routeTimeoutMs = this.providerWaitMs(route.timeout_ms);
    let lastErr: unknown;
    for (let i = 0; i < plan.length; i++) {
      const { model, n } = plan[i]!;
      const waitMs =
        i > 0 && lastErr instanceof UpstreamError
          ? this.backoff(i, lastErr, plan[i - 1]!.model, model)
          : null;
      const timeoutMs = bridge
        ? 0
        : await this.prepareAttempt(r, cfg, model, n, routeTimeoutMs, waitMs);
      const t0 = this.now();
      const tc = bridge ? this.bridgeCtl(r.userStop) : this.timeoutCtl(timeoutMs, r.signal);
      try {
        const res = await provider.chat(this.baseReq(r, model, cfg, tc.signal));
        if (r.expect_json) {
          try {
            JSON.parse(res.content);
          } catch {
            throw Object.assign(new UpstreamError('malformed', 'bad json'), { usage: res.usage });
          }
        }
        await this.log(r, cfg, model, n, res.usage, this.now() - t0, true, null);
        return {
          content: res.content,
          model,
          attempts: n,
          usage: res.usage,
          cost_usd: calcCost(model, res.usage, cfg.prices, this.d.events),
        };
      } catch (e) {
        const callerAborted = (bridge ? r.userStop?.aborted : r.signal?.aborted) ?? false;
        const err = this.asUpstream(e, tc.timedOut(), callerAborted);
        const usage: Usage = (e as { usage?: Usage }).usage ?? {
          tokens_in: 0,
          tokens_cached: 0,
          tokens_out: 0,
        };
        await this.log(
          r,
          cfg,
          model,
          n,
          usage,
          this.now() - t0,
          false,
          this.loggedKind(err, tc.timedOut(), callerAborted),
        );
        lastErr = err;
        if (!err.retryable || r.signal?.aborted) break;
      } finally {
        tc.done();
      }
    }
    throw this.toFinal(lastErr);
  }

  /**
   * 流式：首个 delta 发出前失败按同样的计划重试/降级；发出首个 delta 后出错不再重试，抛 LLMError（调用方标 interrupted）。
   * 首字超时 = 路由 timeout_ms（问答类建议在 model_routes 配 15000）。有 deadlineAt 时再与截止前 2 秒取更小值。
   * 桥接提供方改用 BRIDGE_TOTAL_LIMIT_MS，不用场景 timeout_ms。
   */
  async *stream(r: GatewayRequest): AsyncIterable<StreamChunk & { model?: ModelId }> {
    const cfg = await this.preflight();
    const route = cfg.routes[r.scene];
    const provider = this.provider(r.scene);
    const bridge = this.isBridge(provider);
    if (bridge) this.bridgeKey(r);
    const plan = planAttempts(route.model, route.fallback, bridge ? 0 : cfg.max_retries);
    const routeTimeoutMs = this.providerWaitMs(route.timeout_ms);
    let lastErr: unknown;
    for (let i = 0; i < plan.length; i++) {
      const { model, n } = plan[i]!;
      const waitMs =
        i > 0 && lastErr instanceof UpstreamError
          ? this.backoff(i, lastErr, plan[i - 1]!.model, model)
          : null;
      const timeoutMs = bridge
        ? 0
        : await this.prepareAttempt(r, cfg, model, n, routeTimeoutMs, waitMs);
      const t0 = this.now();
      const tc = bridge ? this.bridgeCtl(r.userStop) : this.timeoutCtl(timeoutMs, r.signal);
      let started = false;
      try {
        for await (const c of provider.stream(this.baseReq(r, model, cfg, tc.signal))) {
          if (c.type === 'delta') {
            if (!started) {
              started = true;
              tc.clearTimer();
            }
            yield c;
          } else {
            await this.log(r, cfg, model, n, c.usage, this.now() - t0, true, null);
            yield { ...c, model };
            return;
          }
        }
        throw new UpstreamError('malformed', 'stream ended without done');
      } catch (e) {
        const callerAborted = (bridge ? r.userStop?.aborted : r.signal?.aborted) ?? false;
        const err = this.asUpstream(e, tc.timedOut(), callerAborted);
        const kind = this.loggedKind(err, tc.timedOut(), callerAborted);
        await this.log(
          r,
          cfg,
          model,
          n,
          { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
          this.now() - t0,
          false,
          started ? `interrupted:${kind}` : kind,
        );
        lastErr = err;
        if (started || !err.retryable || r.signal?.aborted) break;
      } finally {
        tc.done();
      }
    }
    throw this.toFinal(lastErr);
  }

  private async logEmbed(
    opts: EmbedCallOptions,
    scene: EmbedScene,
    cfg: GatewayConfig,
    model: EmbeddingModelId,
    n: number,
    usage: Usage,
    latency: number,
    ok: boolean,
    error: string | null,
  ) {
    await this.d.log.write({
      user_id: opts.user_id ?? null,
      job_card_id: opts.job_card_id ?? null,
      scene,
      step: opts.step ?? null,
      model,
      reasoning: null,
      ...usage,
      cost_usd: calcEmbedCost(model, usage, cfg.embed_prices),
      latency_ms: latency,
      ok,
      counted: ok ? (opts.counted ?? false) : false,
      redacted_count: opts.redacted_count ?? 0,
      attempt: n,
      error,
    });
  }

  /**
   * 向量：校验 texts 非空且不超过单批上限 → 熔断 → 同模型重试（无 4.7 降级）→ 维度必须为 1024。
   * 日志字段与 chat 相同，reasoning 为空，不记原文。
   */
  async embed(
    texts: string[],
    scene: EmbedScene,
    opts: EmbedCallOptions = {},
  ): Promise<EmbedGatewayResult> {
    const cfg = await this.d.config.get();
    const route = cfg.embed_routes[scene];
    if (!Array.isArray(texts) || texts.length === 0)
      throw new EmbedInputError('empty', 'texts must be non-empty');
    if (texts.length > route.batch_max)
      throw new EmbedInputError('over_batch', `texts exceed batch limit ${route.batch_max}`);
    await this.assertCircuit(cfg);
    const provider = this.provider(scene, this.d.embedProvider ?? this.d.provider);
    const timeoutMs = this.d.timeoutMsOverride ?? route.timeout_ms;
    const total = cfg.max_retries + 1;
    let lastErr: unknown;
    for (let i = 0; i < total; i++) {
      const n = i + 1;
      if (i > 0 && lastErr instanceof UpstreamError)
        await this.sleep(this.backoff(i, lastErr, route.model, route.model));
      const t0 = this.now();
      const tc = this.timeoutCtl(timeoutMs, opts.signal);
      try {
        const res = await provider.embed({
          model: route.model,
          texts,
          dimensions: EMBEDDING_DIM,
          signal: tc.signal,
          scene,
        });
        if (!vectorsMatch(res.vectors, texts.length, EMBEDDING_DIM))
          throw Object.assign(new UpstreamError('malformed', 'embedding dimension'), {
            usage: res.usage,
          });
        await this.logEmbed(
          opts,
          scene,
          cfg,
          route.model,
          n,
          res.usage,
          this.now() - t0,
          true,
          null,
        );
        return {
          vectors: res.vectors,
          model: route.model,
          attempts: n,
          usage: res.usage,
          cost_usd: calcEmbedCost(route.model, res.usage, cfg.embed_prices),
        };
      } catch (e) {
        const err = this.asUpstream(e, tc.timedOut(), opts.signal?.aborted ?? false);
        const usage: Usage = (e as { usage?: Usage }).usage ?? {
          tokens_in: 0,
          tokens_cached: 0,
          tokens_out: 0,
        };
        await this.logEmbed(
          opts,
          scene,
          cfg,
          route.model,
          n,
          usage,
          this.now() - t0,
          false,
          err.kind,
        );
        lastErr = err;
        if (!err.retryable || opts.signal?.aborted) break;
      } finally {
        tc.done();
      }
    }
    throw this.toFinal(lastErr);
  }
}
