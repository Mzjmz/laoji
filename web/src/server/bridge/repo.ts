import 'server-only';
// 0019 只在本地库与测试库。0023 把 kind 扩到 qa 与 chat。生产 purge 直接返回。入队前拦截手机、邮箱、身份证。
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { idChecksumOk } from '@/server/resume/redact';
import { isNonProdAppEnv } from '@/server/testConfig/env';

/**
 * worker 单任务上限，与 tools/bridge-worker/worker.mjs 的 JOB_LIMIT_MS 保持一致（改一处要改两处，
 * tests/server/bridge/lease.test.ts 会对照两边）。worker 不续租，所以租约必须长过它再加余量。
 */
export const BRIDGE_WORKER_JOB_LIMIT_MS = 15 * 60 * 1000;
export const BRIDGE_LEASE_MARGIN_MS = 3 * 60 * 1000;
/** 租约 1080 秒（18 分钟），上限 3。轮询退避 5–15 秒。总时限 15 分钟，超时 error=timeout，调用方映射 AI_TIMEOUT。 */
export const BRIDGE_LEASE_SECONDS = (BRIDGE_WORKER_JOB_LIMIT_MS + BRIDGE_LEASE_MARGIN_MS) / 1000;
export const BRIDGE_MAX_ATTEMPTS = 3;
/** 含首次。no_result / schema_failed 再领 1 次后结束，不再走到 3 次。 */
export const BRIDGE_DETERMINISTIC_MAX_ATTEMPTS = 2;
export const BRIDGE_POLL_MIN_SECONDS = 5;
export const BRIDGE_POLL_MAX_SECONDS = 15;
export const BRIDGE_TOTAL_LIMIT_MS = 15 * 60 * 1000;
export const BRIDGE_PURGE_MS = 24 * 60 * 60 * 1000;
export const BRIDGE_COLS =
  'id,idempotency_key,kind,status,payload_redacted,result,error,claimed_by,claim_expires_at,attempts,created_at,expires_at';

const PHONE = '(?<![\\dA-Za-z])(?:\\+?86[\\s-]?)?1[3-9]\\d(?:[\\s-]?\\d){8}(?![\\dA-Za-z])';
const EMAIL = '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+';
const IDCARD =
  '(?<![\\dA-Za-z])[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?![\\dA-Za-z])';

export type BridgeKind = 'jobprep' | 'ppt' | 'organize' | 'qa' | 'chat';
export type BridgeStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type BridgePiiHit = 'phone' | 'email' | 'idcard';
export interface BridgeJob {
  id: string;
  idempotency_key: string;
  kind: BridgeKind;
  status: BridgeStatus;
  payload_redacted: unknown;
  result: unknown;
  error: string | null;
  claimed_by: string | null;
  claim_expires_at: string | null;
  attempts: number;
  created_at: string;
  expires_at: string;
}
export interface BridgeEnqueue {
  idempotency_key: string;
  kind: BridgeKind;
  payload_redacted: unknown;
}
export interface BridgeComplete {
  id: string;
  worker: string;
  ok: boolean;
  result: unknown;
  error: string | null;
}
export class BridgePayloadError extends Error {
  readonly name = 'BridgePayloadError';
  constructor(readonly hit: BridgePiiHit) {
    super('bridge_payload_rejected');
  }
}
/** 入队 RPC 看见停止意图，不建任务。 */
export class BridgeStoppedError extends Error {
  readonly name = 'BridgeStoppedError';
  constructor() {
    super('user stop');
  }
}
/** 非当前租约持有者返回 null。超时行改为 failed 后同样返回 null。 */
export interface BridgeRepo {
  enqueue(input: BridgeEnqueue): Promise<BridgeJob>;
  claim(worker: string): Promise<BridgeJob | null>;
  complete(input: BridgeComplete): Promise<BridgeJob | null>;
  cancel(id: string): Promise<BridgeJob | null>;
  purge(): Promise<number>;
  /** 只读。不新增表、列或 RPC。 */
  get(id: string): Promise<BridgeJob | null>;
  /** 幂等键前缀。只读已有列，用来取消当前用户自己的任务。 */
  listByPrefix(prefix: string): Promise<BridgeJob[]>;
}

const KINDS: readonly BridgeKind[] = ['jobprep', 'ppt', 'organize', 'qa', 'chat'];
function isKind(value: string): value is BridgeKind {
  return KINDS.includes(value as BridgeKind);
}
function fold(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return raw.normalize('NFKC').replace(/(?<=\d)[\s\-‐‑‒–—−]+(?=\d)/g, '');
}
export function findBridgePii(value: unknown): BridgePiiHit | null {
  const text = fold(value);
  if (new RegExp(PHONE).test(text)) return 'phone';
  if (new RegExp(EMAIL).test(text)) return 'email';
  const cards = text.match(new RegExp(IDCARD, 'g')) ?? [];
  return cards.some((card) => idChecksumOk(card)) ? 'idcard' : null;
}
function rejectPii(value: unknown): void {
  const hit = findBridgePii(value);
  if (hit) throw new BridgePayloadError(hit);
}
function jsonClone(value: unknown): unknown {
  return value == null ? null : structuredClone(value);
}
function copy(row: BridgeJob): BridgeJob {
  return {
    ...row,
    payload_redacted: jsonClone(row.payload_redacted),
    result: jsonClone(row.result),
  };
}
function at(iso: string | null): number {
  return iso ? Date.parse(iso) : Number.NaN;
}
function deterministicError(error: string | null): boolean {
  return error === 'no_result' || error === 'schema_failed';
}
/** 确定性失败在第 2 次领取后终止。其它失败仍用 BRIDGE_MAX_ATTEMPTS。 */
export function bridgeFailureTerminal(error: string | null, attempts: number): boolean {
  const cap = deterministicError(error) ? BRIDGE_DETERMINISTIC_MAX_ATTEMPTS : BRIDGE_MAX_ATTEMPTS;
  return attempts >= cap;
}

/** 与 0019 的 bridge_claim / bridge_complete / bridge_purge 对齐。测试只用这份。 */
export class MemoryBridgeRepo implements BridgeRepo {
  private readonly rows: BridgeJob[] = [];
  private gate: Promise<void> = Promise.resolve();
  /** leaseSeconds 对应 bridge_claim 的 lease_seconds 参数；默认用服务端租约。 */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly leaseSeconds: number = BRIDGE_LEASE_SECONDS,
  ) {}
  enqueue(input: BridgeEnqueue): Promise<BridgeJob> {
    return this.lock(() => this.enqueueSync(input));
  }
  claim(worker: string): Promise<BridgeJob | null> {
    return this.lock(() => this.claimSync(worker));
  }
  complete(input: BridgeComplete): Promise<BridgeJob | null> {
    return this.lock(() => this.completeSync(input));
  }
  cancel(id: string): Promise<BridgeJob | null> {
    return this.lock(() => this.cancelSync(id));
  }
  purge(): Promise<number> {
    return this.lock(() => this.purgeSync());
  }
  get(id: string): Promise<BridgeJob | null> {
    return this.lock(() => {
      const row = this.rows.find((item) => item.id === id);
      return row ? copy(row) : null;
    });
  }
  listByPrefix(prefix: string): Promise<BridgeJob[]> {
    return this.lock(() =>
      this.rows.filter((row) => row.idempotency_key.startsWith(prefix)).map((row) => copy(row)),
    );
  }
  private lock<T>(fn: () => T): Promise<T> {
    const run = this.gate.then(() => fn());
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  private enqueueSync(input: BridgeEnqueue): BridgeJob {
    if (!isKind(input.kind)) throw new Error('bridge_kind');
    const found = this.rows.find((row) => row.idempotency_key === input.idempotency_key);
    if (found) return copy(found);
    rejectPii(input.payload_redacted);
    const now = this.now();
    const row: BridgeJob = {
      id: crypto.randomUUID(),
      idempotency_key: input.idempotency_key,
      kind: input.kind,
      status: 'queued',
      payload_redacted: jsonClone(input.payload_redacted),
      result: null,
      error: null,
      claimed_by: null,
      claim_expires_at: null,
      attempts: 0,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + BRIDGE_TOTAL_LIMIT_MS).toISOString(),
    };
    this.rows.push(row);
    return copy(row);
  }
  private failStale(now: number): void {
    for (const row of this.rows) {
      if (row.status !== 'queued' && row.status !== 'running') continue;
      const timedOut = at(row.expires_at) <= now;
      const leaseOver = !(at(row.claim_expires_at) >= now);
      const capped = row.attempts >= BRIDGE_MAX_ATTEMPTS && (row.status === 'queued' || leaseOver);
      if (!timedOut && !capped) continue;
      row.status = 'failed';
      row.error = timedOut ? 'timeout' : 'max_attempts';
    }
  }
  private claimSync(worker: string): BridgeJob | null {
    const now = this.now().getTime();
    this.failStale(now);
    const open = this.rows.filter((row) => {
      if (at(row.expires_at) <= now || row.attempts >= BRIDGE_MAX_ATTEMPTS) return false;
      if (row.status === 'queued') return true;
      return row.status === 'running' && at(row.claim_expires_at) < now;
    });
    open.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const row = open[0];
    if (!row) return null;
    row.status = 'running';
    row.attempts += 1;
    row.claimed_by = worker;
    row.claim_expires_at = new Date(now + this.leaseSeconds * 1000).toISOString();
    return copy(row);
  }
  private completeSync(input: BridgeComplete): BridgeJob | null {
    const row = this.rows.find((item) => item.id === input.id);
    if (!row) return null;
    const now = this.now().getTime();
    if ((row.status === 'queued' || row.status === 'running') && at(row.expires_at) <= now) {
      row.status = 'failed';
      row.error = 'timeout';
      return null;
    }
    const holder =
      row.status === 'running' &&
      row.claimed_by === input.worker &&
      at(row.claim_expires_at) > now &&
      at(row.expires_at) > now;
    if (!holder) return null;
    if (input.ok) {
      row.status = 'succeeded';
      row.result = jsonClone(input.result);
      row.error = null;
      return copy(row);
    }
    if (bridgeFailureTerminal(input.error, row.attempts)) {
      row.status = 'failed';
      row.error = input.error ?? 'max_attempts';
      return copy(row);
    }
    row.status = 'queued';
    row.error = input.error;
    row.claimed_by = null;
    row.claim_expires_at = null;
    return copy(row);
  }
  private cancelSync(id: string): BridgeJob | null {
    const row = this.rows.find((item) => item.id === id);
    if (!row) return null;
    if (row.status === 'cancelled') return copy(row);
    if (row.status !== 'queued' && row.status !== 'running') return null;
    row.status = 'cancelled';
    row.claimed_by = null;
    row.claim_expires_at = null;
    return copy(row);
  }
  private purgeSync(): number {
    const cutoff = this.now().getTime() - BRIDGE_PURGE_MS;
    let n = 0;
    for (const row of this.rows) {
      if (at(row.created_at) > cutoff) continue;
      if (row.payload_redacted == null && row.result == null) continue;
      row.payload_redacted = null;
      row.result = null;
      n += 1;
    }
    return n;
  }
}

type DbErr = { code?: string; message?: string } | null;
function dbError(error: DbErr): Error {
  return new Error(`db error ${error?.code ?? 'unknown'}`);
}
function asJob(data: unknown): BridgeJob | null {
  const row = (Array.isArray(data) ? data[0] : data) as BridgeJob | null | undefined;
  return row?.id ? row : null;
}

/** service_role。表无策略，anon 与 authenticated 进不去。 */
export class SupabaseBridgeRepo implements BridgeRepo {
  constructor(private readonly db: SupabaseClient) {}
  async enqueue(input: BridgeEnqueue): Promise<BridgeJob> {
    if (!isKind(input.kind)) throw new Error('bridge_kind');
    const existing = await this.byKey(input.idempotency_key);
    if (existing) return existing;
    rejectPii(input.payload_redacted);
    if (input.kind === 'qa' || input.kind === 'chat') {
      const gated = (await this.rpc('chat_enqueue_job', {
        p_idempotency_key: input.idempotency_key,
        p_kind: input.kind,
        p_payload: input.payload_redacted ?? null,
      })) as { fallback?: boolean; stopped?: boolean; job?: BridgeJob | null } | null;
      if (gated && !gated.fallback) {
        if (gated.stopped || !gated.job?.id) throw new BridgeStoppedError();
        return gated.job;
      }
    }
    const inserted = await this.db
      .from('bridge_job')
      .insert({
        idempotency_key: input.idempotency_key,
        kind: input.kind,
        payload_redacted: input.payload_redacted ?? null,
        status: 'queued',
      })
      .select(BRIDGE_COLS)
      .maybeSingle();
    if (inserted.error?.code === '23505') {
      const again = await this.byKey(input.idempotency_key);
      if (again) return again;
    }
    if (inserted.error) throw dbError(inserted.error);
    const row = asJob(inserted.data);
    if (!row) throw new Error('db error no_data');
    return row;
  }
  async claim(worker: string): Promise<BridgeJob | null> {
    return asJob(
      await this.rpc('bridge_claim', {
        worker,
        lease_seconds: BRIDGE_LEASE_SECONDS,
        max_attempts: BRIDGE_MAX_ATTEMPTS,
      }),
    );
  }
  async complete(input: BridgeComplete): Promise<BridgeJob | null> {
    // 0019 在 attempts>=3 前会把失败重新排队。确定性失败第 2 次直接写 failed，不新增迁移。
    const current = !input.ok && deterministicError(input.error) ? await this.get(input.id) : null;
    const now = Date.now();
    if (
      current &&
      bridgeFailureTerminal(input.error, current.attempts) &&
      current.status === 'running' &&
      current.claimed_by === input.worker &&
      at(current.claim_expires_at) > now &&
      at(current.expires_at) > now
    ) {
      const updated = await this.db
        .from('bridge_job')
        .update({ status: 'failed', error: input.error })
        .eq('id', input.id)
        .eq('status', 'running')
        .eq('claimed_by', input.worker)
        .select(BRIDGE_COLS)
        .maybeSingle();
      if (updated.error) throw dbError(updated.error);
      const row = asJob(updated.data);
      if (row) return row;
    }
    return asJob(
      await this.rpc('bridge_complete', {
        p_id: input.id,
        worker: input.worker,
        ok: input.ok,
        p_result: input.result ?? null,
        p_error: input.error,
      }),
    );
  }
  async cancel(id: string): Promise<BridgeJob | null> {
    const updated = await this.db
      .from('bridge_job')
      .update({ status: 'cancelled', claimed_by: null, claim_expires_at: null })
      .eq('id', id)
      .in('status', ['queued', 'running'])
      .select(BRIDGE_COLS)
      .maybeSingle();
    if (updated.error) throw dbError(updated.error);
    const row = asJob(updated.data);
    if (row) return row;
    const current = await this.one('id', id);
    return current?.status === 'cancelled' ? current : null;
  }
  async purge(): Promise<number> {
    const res = await this.rpc('bridge_purge', {});
    return typeof res === 'number' ? res : 0;
  }
  get(id: string): Promise<BridgeJob | null> {
    return this.one('id', id);
  }
  async listByPrefix(prefix: string): Promise<BridgeJob[]> {
    const res = await this.db
      .from('bridge_job')
      .select(BRIDGE_COLS)
      .like('idempotency_key', `${prefix}%`);
    if (res.error) throw dbError(res.error);
    return (Array.isArray(res.data) ? res.data : []).filter(
      (row): row is BridgeJob => Boolean((row as BridgeJob | null)?.id),
    );
  }
  private byKey(key: string): Promise<BridgeJob | null> {
    return this.one('idempotency_key', key);
  }
  private async one(col: 'id' | 'idempotency_key', value: string): Promise<BridgeJob | null> {
    const res = await this.db.from('bridge_job').select(BRIDGE_COLS).eq(col, value).maybeSingle();
    if (res.error) throw dbError(res.error);
    return asJob(res.data);
  }
  private async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const res = (await this.db.rpc(fn, args)) as { data: unknown; error: DbErr };
    if (res.error) throw dbError(res.error);
    return res.data;
  }
}

/** 挂在现有 cron 上。生产或没有 service key 时返回 0，失败不挡住其它清扫。 */
export async function purgeBridgeJobs(env: Env = process.env): Promise<number> {
  if (!isNonProdAppEnv(env) || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return 0;
  try {
    return await new SupabaseBridgeRepo(getServiceClient(env)).purge();
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    const error = /^db error [\w-]+$/.test(message) ? message : 'error';
    console.error(JSON.stringify({ event: 'cron_failed', job: 'bridge_purge', error }));
    return 0;
  }
}
