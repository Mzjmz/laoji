import { secretMatches, testHooksActive, TEST_HOOKS_SECRET_HEADER, type Env } from './env.js';

/** 钩子 4/5 与 quota_release_expired。先过 testHooksActive。不读 MOCK_LLM_FAULT。 */

export const X_TEST_RETRIEVAL_SCORE_HEADER = 'x-test-retrieval-score';

export interface RetrievalScore {
  hybrid: number;
  vector: number;
}

/** `hybrid=0.34,vector=0.46`。两项都要有，且都在 [0, 1]。 */
export function parseRetrievalScore(raw: string | null | undefined): RetrievalScore | null {
  if (!raw || !raw.trim()) return null;
  let hybrid: number | undefined;
  let vector: number | undefined;
  for (const part of raw.split(',')) {
    const piece = part.trim();
    if (!piece) return null;
    const eq = piece.indexOf('=');
    if (eq <= 0) return null;
    const key = piece.slice(0, eq).trim();
    const text = piece.slice(eq + 1).trim();
    if ((key !== 'hybrid' && key !== 'vector') || !/^\d+(\.\d+)?$/.test(text)) return null;
    const n = Number(text);
    if (n > 1) return null;
    if (key === 'hybrid') {
      if (hybrid !== undefined) return null;
      hybrid = n;
    } else {
      if (vector !== undefined) return null;
      vector = n;
    }
  }
  return hybrid === undefined || vector === undefined ? null : { hybrid, vector };
}

/** 头优先且需密钥。头非法不回落环境变量；密钥不对则忽略头。 */
export function retrievalScoreFromRequest(
  req: { headers: { get(name: string): string | null } },
  env: Env = process.env,
): RetrievalScore | null {
  if (!testHooksActive(env)) return null;
  const header = req.headers.get(X_TEST_RETRIEVAL_SCORE_HEADER);
  if (
    header !== null &&
    secretMatches(req.headers.get(TEST_HOOKS_SECRET_HEADER), env['TEST_HOOKS_SECRET'])
  ) {
    return parseRetrievalScore(header);
  }
  return parseRetrievalScore(env['MOCK_RETRIEVAL_SCORE']);
}

export type EmbedderFault = 'timeout' | 'error' | 'slow';
/** slow 的默认等待。单测可传入 sleep / slowMs。 */
export const EMBEDDER_SLOW_MS = 5_000;

/** 只在钩子开启且 EMBEDDER=mock 时认 timeout|error|slow。其它值（含 MOCK_LLM_FAULT）忽略。 */
export function embedderFaultFromEnv(env: Env = process.env): EmbedderFault | null {
  if (!testHooksActive(env) || env['EMBEDDER'] !== 'mock') return null;
  const v = env['MOCK_EMBEDDER_FAULT'];
  return v === 'timeout' || v === 'error' || v === 'slow' ? v : null;
}

function faultError(kind: 'timeout' | 'error'): Error {
  const err = new Error(kind === 'timeout' ? 'embed timeout' : 'embed unavailable');
  return Object.assign(err, { code: kind });
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      reject(faultError('timeout'));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface EmbedderFaultOpts {
  slowMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** error 立即失败。timeout 有 signal 则等到 abort，否则立即失败。slow 等待后以 timeout 失败。 */
export async function applyEmbedderFault(
  fault: EmbedderFault | null,
  opts: EmbedderFaultOpts = {},
): Promise<void> {
  if (!fault) return;
  if (fault === 'error') throw faultError('error');
  if (fault === 'timeout') {
    const signal = opts.signal;
    if (signal && !signal.aborted) {
      await new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(faultError('timeout')), { once: true });
      });
    }
    throw faultError('timeout');
  }
  await (opts.sleep ?? delay)(opts.slowMs ?? EMBEDDER_SLOW_MS, opts.signal);
  throw faultError('timeout');
}

export interface FaultyEmbedTarget {
  model?: string;
  embed(texts: string[], scene: 'embedding'): Promise<number[][]>;
}

/** 无故障时原样返回。有故障时 embed 先失败，不调用 inner。 */
export function withEmbedderFault<T extends FaultyEmbedTarget>(
  inner: T,
  env: Env = process.env,
  opts?: EmbedderFaultOpts,
): T {
  const fault = embedderFaultFromEnv(env);
  if (!fault) return inner;
  return {
    ...inner,
    embed: async (texts: string[], scene: 'embedding') => {
      await applyEmbedderFault(fault, opts);
      return inner.embed(texts, scene);
    },
  };
}

export interface QuotaReleaseClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export type QuotaReleaseResult =
  | { ok: false; reason: 'hooks_inactive' | 'no_service_role' | 'rpc_error' }
  | { ok: true; released: number };

/** service_role 调 quota_release_expired()。钩子关闭不碰 client，不返回上游 message。 */
export async function releaseExpiredQuota(
  env: Env,
  client: QuotaReleaseClient | null,
): Promise<QuotaReleaseResult> {
  if (!testHooksActive(env)) return { ok: false, reason: 'hooks_inactive' };
  if (!client) return { ok: false, reason: 'no_service_role' };
  const { data, error } = await client.rpc('quota_release_expired', {});
  if (error) return { ok: false, reason: 'rpc_error' };
  const n = typeof data === 'number' ? data : typeof data === 'string' ? Number(data) : Number.NaN;
  if (!Number.isInteger(n) || n < 0) return { ok: false, reason: 'rpc_error' };
  return { ok: true, released: n };
}
