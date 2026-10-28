import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import {
  PrepIndexConflict,
  type PrepQuotaKind,
  type PrepReservation,
} from '@/server/prep/pipeline';

/** 0002 quota_reservation 列。select 用这份字面量，不写 *。 */
export const QUOTA_RESERVATION_COLS =
  'id,user_id,job_card_id,kind,task_id,idem_key,lease_token,quota_date,status,phase,step2_failed_at,created_at,expires_at,settled_at,released_at,release_reason';

const SKIP_INSERT = new Set(['step2_failed_at', 'created_at', 'settled_at', 'released_at']);

export type PrepReleaseReason = NonNullable<PrepReservation['release_reason']>;
type Maybe<T> = T | Promise<T>;
type DbError = { code?: string; message?: string; details?: string } | null;
type Raw = Record<string, unknown>;

/** 与 MemoryPrepReservationRepo 相同的公开方法。返回值允许同步，所以不改 pipeline.ts。 */
export interface PrepReservationRepo {
  tally(
    userId: string,
    quotaDate: string,
    kind: PrepQuotaKind,
  ): Maybe<{ used: number; reserved: number }>;
  findByIdem(idem: string): Maybe<PrepReservation | null>;
  findActive(kind: PrepQuotaKind, jobCardId: string): Maybe<PrepReservation | null>;
  insert(row: PrepReservation): Maybe<PrepReservation>;
  delete(id: string): Maybe<void>;
  readReserved(
    userId: string,
    kind: PrepQuotaKind,
    jobCardId: string,
  ): Maybe<PrepReservation | null>;
  settle(userId: string, id: string, leaseToken: string, now: string): Maybe<boolean>;
  release(
    userId: string,
    id: string,
    leaseToken: string,
    reason: PrepReleaseReason,
    now: string,
  ): Maybe<boolean>;
  discard(userId: string, id: string, leaseToken: string, now: string): Maybe<boolean>;
}

function mapError(error: NonNullable<DbError>): never {
  if (error.code === '23505') {
    const text = `${error.message ?? ''}\n${error.details ?? ''}`;
    if (text.includes('quota_reservation_idem_key_key')) {
      throw new PrepIndexConflict('quota_reservation_idem_key_key');
    }
    if (text.includes('quota_reservation_active_uq')) {
      throw new PrepIndexConflict('quota_reservation_active_uq');
    }
  }
  throw new Error(`db error ${error.code ?? 'unknown'}`);
}

function toReservation(raw: Raw): PrepReservation {
  const row: PrepReservation & { lease_token?: string; expires_at?: string } = {
    id: String(raw.id),
    user_id: String(raw.user_id),
    job_card_id: raw.job_card_id == null ? null : String(raw.job_card_id),
    kind: raw.kind as PrepQuotaKind,
    task_id: String(raw.task_id),
    idem_key: String(raw.idem_key),
    status: raw.status as PrepReservation['status'],
    phase: raw.phase as PrepReservation['phase'],
    quota_date: String(raw.quota_date),
    release_reason: (raw.release_reason ?? null) as PrepReservation['release_reason'],
  };
  if (typeof raw.lease_token === 'string') row.lease_token = raw.lease_token;
  if (typeof raw.expires_at === 'string') row.expires_at = raw.expires_at;
  return row;
}

function insertBody(row: PrepReservation): Raw {
  const extra = row as PrepReservation & { lease_token?: string; expires_at?: string };
  const source: Raw = { ...row, lease_token: extra.lease_token, expires_at: extra.expires_at };
  const body: Raw = {};
  for (const key of QUOTA_RESERVATION_COLS.split(',')) {
    if (!SKIP_INSERT.has(key) && source[key] !== undefined) body[key] = source[key];
  }
  return body;
}

/** PREP_REPO=supabase 时受理、围栏、重试和删卡读这份仓储。测试进程不自动连库。 */
export function boundReservationRepo(): SupabasePrepReservationRepo | null {
  if (process.env.PREP_REPO !== 'supabase') return null;
  if (SupabasePrepReservationRepo.bound) return SupabasePrepReservationRepo.bound;
  if (process.env.NODE_ENV === 'test') return null;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const live = new SupabasePrepReservationRepo(getServiceClient());
  SupabasePrepReservationRepo.bound = live;
  return live;
}

type Pred = ['eq' | 'gt' | 'lte', string, string];
interface Updater {
  eq(key: string, value: string): Updater;
  gt(key: string, value: string): Updater;
  lte(key: string, value: string): Updater;
  select(cols: string): { maybeSingle(): Promise<{ data: unknown; error: DbError }> };
}

/** 不接 pipeline。冲突来自 0002 已有唯一索引，条件更新不走 quota_settle。 */
export class SupabasePrepReservationRepo implements PrepReservationRepo {
  static bound: SupabasePrepReservationRepo | null = null;
  constructor(private readonly db: SupabaseClient) {}
  private async one(query: PromiseLike<{ data: unknown; error: DbError }>) {
    const result = await query;
    if (result.error) mapError(result.error);
    return result.data ? toReservation(result.data as Raw) : null;
  }
  async tally(userId: string, quotaDate: string, kind: PrepQuotaKind) {
    const result = await this.db
      .from('quota_reservation')
      .select('status')
      .eq('user_id', userId)
      .eq('quota_date', quotaDate)
      .eq('kind', kind);
    if (result.error) mapError(result.error);
    let used = 0;
    let reserved = 0;
    for (const row of (result.data ?? []) as { status?: string }[]) {
      if (row.status === 'settled') used += 1;
      else if (row.status === 'reserved') reserved += 1;
    }
    return { used, reserved };
  }
  findByIdem(idem: string) {
    return this.one(
      this.db
        .from('quota_reservation')
        .select(QUOTA_RESERVATION_COLS)
        .eq('idem_key', idem)
        .maybeSingle(),
    );
  }
  findActive(kind: PrepQuotaKind, jobCardId: string) {
    return this.one(this.reserved(kind, jobCardId).maybeSingle());
  }
  readReserved(userId: string, kind: PrepQuotaKind, jobCardId: string) {
    return this.one(this.reserved(kind, jobCardId).eq('user_id', userId).maybeSingle());
  }
  async insert(row: PrepReservation) {
    const result = await this.db
      .from('quota_reservation')
      .insert(insertBody(row))
      .select(QUOTA_RESERVATION_COLS)
      .single();
    if (result.error) mapError(result.error);
    if (!result.data) throw new Error('db error no_data');
    return toReservation(result.data as Raw);
  }
  async delete(id: string) {
    const result = await this.db.from('quota_reservation').delete().eq('id', id);
    if (result.error) mapError(result.error);
  }
  settle(userId: string, id: string, leaseToken: string, now: string) {
    return this.finish(userId, id, leaseToken, now, {
      status: 'settled',
      settled_at: now,
      released_at: null,
      release_reason: null,
    });
  }
  release(userId: string, id: string, leaseToken: string, reason: PrepReleaseReason, now: string) {
    return this.finish(userId, id, leaseToken, now, {
      status: 'released',
      released_at: now,
      settled_at: null,
      release_reason: reason,
    });
  }
  async discard(userId: string, id: string, leaseToken: string, now: string) {
    const result = await this.db
      .from('quota_reservation')
      .select('id')
      .eq('user_id', userId)
      .eq('id', id)
      .eq('status', 'reserved')
      .eq('lease_token', leaseToken)
      .gt('expires_at', now)
      .maybeSingle();
    if (result.error) mapError(result.error);
    return result.data == null;
  }
  patchReserved(id: string, patch: Partial<Pick<PrepReservation, 'status' | 'phase' | 'release_reason'>>) {
    const body: Raw = { ...patch };
    if (patch.status === 'released') body.released_at = new Date().toISOString();
    if (patch.status === 'settled') body.settled_at = new Date().toISOString();
    return this.touch(body, [['eq', 'id', id], ['eq', 'status', 'reserved']]);
  }
  releaseExpired(id: string, now: string) {
    return this.touch(
      { status: 'released', released_at: now, release_reason: 'expired' },
      [['eq', 'id', id], ['eq', 'status', 'reserved'], ['lte', 'expires_at', now]],
    );
  }
  claimRetry(id: string, leaseToken: string, expiresAt: string) {
    return this.touch(
      { phase: 'running', lease_token: leaseToken, expires_at: expiresAt },
      [['eq', 'id', id], ['eq', 'status', 'reserved'], ['eq', 'phase', 'awaiting_retry']],
    );
  }
  noteStep2Failed(id: string, token: string, now: string, next: string, expiresAt: string) {
    return this.touch(
      { phase: 'awaiting_retry', lease_token: next, expires_at: expiresAt, step2_failed_at: now },
      [['eq', 'id', id], ['eq', 'status', 'reserved'], ['eq', 'lease_token', token], ['gt', 'expires_at', now]],
    );
  }
  async attachLease(jobCardId: string, token: string, expiresAt: string) {
    const result = await this.db
      .from('quota_reservation')
      .update({ lease_token: token, expires_at: expiresAt })
      .eq('kind', 'jobprep_daily')
      .eq('job_card_id', jobCardId)
      .eq('status', 'reserved');
    if (result.error) mapError(result.error);
  }
  restoreReserved(id: string) {
    return this.touch(
      { status: 'reserved', phase: 'awaiting_retry', release_reason: null, released_at: null },
      [['eq', 'id', id]],
    );
  }
  private async touch(patch: Raw, preds: readonly Pred[]) {
    let query = this.db.from('quota_reservation').update(patch) as unknown as Updater;
    for (const [kind, key, value] of preds) query = query[kind](key, value);
    const result = await query.select('id').maybeSingle();
    if (result.error) mapError(result.error);
    return result.data != null;
  }
  private reserved(kind: PrepQuotaKind, jobCardId: string) {
    return this.db
      .from('quota_reservation')
      .select(QUOTA_RESERVATION_COLS)
      .eq('kind', kind)
      .eq('job_card_id', jobCardId)
      .eq('status', 'reserved');
  }
  private async finish(userId: string, id: string, leaseToken: string, now: string, patch: Raw) {
    const result = await this.db
      .from('quota_reservation')
      .update(patch)
      .eq('user_id', userId)
      .eq('id', id)
      .eq('status', 'reserved')
      .eq('lease_token', leaseToken)
      .gt('expires_at', now)
      .select('id')
      .maybeSingle();
    if (result.error) mapError(result.error);
    return result.data != null;
  }
}
