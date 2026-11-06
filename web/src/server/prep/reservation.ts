import 'server-only';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import type { Repo } from '@/server/kb/repo/types';
import { trackServerEvent } from '@/server/kb/services/events';
import { boundReservationRepo, type SupabasePrepReservationRepo } from '@/server/prep/reservation-supabase';

const LEASE_MS = 15 * 60 * 1000;

export type PrepReservationStatus = 'reserved' | 'settled' | 'released';
export type PrepReservationPhase = 'running' | 'awaiting_retry';

/**
 * 进程内的 jobprep 预留。对齐 quota_reservation 里 AC-09-50 用到的列。
 * 受理日记在 quotaDate，到期不跟失败时刻走。
 */
export interface PrepReservation {
  jobCardId: string;
  userId: string;
  status: PrepReservationStatus;
  phase: PrepReservationPhase;
  acceptedAt: string;
  quotaDate: string;
  expiresAt: string;
  /** 0002 quota_reservation.lease_token。每次（重）跑换新。 */
  leaseToken: string;
  releaseReason?: string;
}

const byCard = new Map<string, PrepReservation>();
const tails = new Map<string, Promise<void>>();
const discarded = new Set<string>();

export function clearPrepReservations(): void {
  byCard.clear();
  tails.clear();
  discarded.clear();
}

function enqueue<T>(jobCardId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(jobCardId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  tails.set(
    jobCardId,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function leaseOpen(row: PrepReservation, token: string, now: number): boolean {
  return row.status === 'reserved' && row.leaseToken === token && Date.parse(row.expiresAt) > now;
}

type DbRow = { id: string; user_id: string; quota_date: string; phase: PrepReservationPhase; lease_token?: string; expires_at?: string };

async function activeRow(jobCardId: string): Promise<{ repo: SupabasePrepReservationRepo; row: DbRow } | null> {
  const repo = boundReservationRepo();
  if (!repo) return null;
  const row = (await repo.findActive('jobprep_daily', jobCardId)) as DbRow | null;
  return row ? { repo, row } : null;
}

function paint(jobCardId: string, patch: Partial<PrepReservation>) {
  const local = byCard.get(jobCardId);
  if (local) Object.assign(local, patch);
  return local;
}

export async function publishPrepLease(jobCardId: string): Promise<void> {
  const repo = boundReservationRepo();
  const row = byCard.get(jobCardId);
  if (repo && row) await repo.attachLease(jobCardId, row.leaseToken, row.expiresAt);
}

export function prepReservation(jobCardId: string): PrepReservation | undefined {
  const row = byCard.get(jobCardId);
  return row ? { ...row } : undefined;
}

/** 运行中租约不超过受理日 24:00。重试另说，这里只覆盖首次受理。 */
function runningExpiresAt(acceptedAt: Date, quotaDate: string): string {
  const plus = new Date(acceptedAt.getTime() + LEASE_MS).toISOString();
  const end = shanghaiDayEnd(quotaDate);
  return plus < end ? plus : end;
}

/** 步骤 1 受理成功后记下。此时 phase=running，到期是 min(受理+15 分钟, 受理日 24:00)。 */
export function openPrepReservation(input: {
  jobCardId: string;
  userId: string;
  acceptedAt: Date;
  phase?: PrepReservationPhase;
  expiresAt?: string;
  leaseToken?: string;
}): PrepReservation {
  const quotaDate = shanghaiDate(input.acceptedAt);
  const row: PrepReservation = {
    jobCardId: input.jobCardId,
    userId: input.userId,
    status: 'reserved',
    phase: input.phase ?? 'running',
    acceptedAt: input.acceptedAt.toISOString(),
    quotaDate,
    expiresAt: input.expiresAt ?? runningExpiresAt(input.acceptedAt, quotaDate),
    leaseToken: input.leaseToken ?? crypto.randomUUID(),
  };
  byCard.set(input.jobCardId, row);
  return { ...row };
}

/**
 * 步骤 2 失败：保持 reserved，phase=awaiting_retry，expires_at=受理日上海 24:00。
 * 不改 used / reserved。受理日取 quotaDate，不用失败当时的日历日。
 */
function applyStep2Failed(row: PrepReservation): void {
  row.phase = 'awaiting_retry';
  row.leaseToken = crypto.randomUUID();
  row.expiresAt = shanghaiDayEnd(row.quotaDate);
}

export function markPrepStep2Failed(jobCardId: string): PrepReservation | null {
  const row = byCard.get(jobCardId);
  if (!row || row.status !== 'reserved') return null;
  applyStep2Failed(row);
  return { ...row };
}

/** 步骤 2 失败围栏：令牌相符且未过期才换新令牌，并把到期改到受理日 24:00。 */
export function notePrepStep2Failed(
  jobCardId: string,
  token: string,
  now: number,
): Promise<boolean> {
  if (boundReservationRepo()) {
    return (async () => {
      const hit = await activeRow(jobCardId);
      const fresh = hit && hit.row.lease_token === token && Date.parse(hit.row.expires_at ?? '') > now;
      if (!hit || !fresh) return false;
      const next = crypto.randomUUID();
      const end = shanghaiDayEnd(hit.row.quota_date);
      const nowIso = new Date(now).toISOString();
      if (!(await hit.repo.noteStep2Failed(hit.row.id, token, nowIso, next, end))) return false;
      paint(jobCardId, { phase: 'awaiting_retry', leaseToken: next, expiresAt: end });
      return true;
    })();
  }
  return enqueue(jobCardId, async () => {
    const row = byCard.get(jobCardId);
    if (!row || !leaseOpen(row, token, now)) return false;
    applyStep2Failed(row);
    return true;
  });
}

/** 重试开始。对齐 quota_retry_start：awaiting_retry 且未过受理日才换新令牌。 */
export function rotatePrepReservation(
  jobCardId: string,
  now: number,
): Promise<PrepReservation | null> {
  if (boundReservationRepo()) {
    return (async () => {
      const hit = await activeRow(jobCardId);
      const end = hit ? Date.parse(shanghaiDayEnd(hit.row.quota_date)) : 0;
      const retry = !!hit && hit.row.phase === 'awaiting_retry' && now < end;
      if (!hit || !retry || Date.parse(hit.row.expires_at ?? '') <= now) return null;
      const leaseToken = crypto.randomUUID();
      const expiresAt = new Date(Math.min(now + LEASE_MS, end)).toISOString();
      if (!(await hit.repo.claimRetry(hit.row.id, leaseToken, expiresAt))) return null;
      paint(jobCardId, { phase: 'running', leaseToken, expiresAt });
      return {
        jobCardId, userId: hit.row.user_id, status: 'reserved', phase: 'running',
        acceptedAt: new Date(now).toISOString(), quotaDate: hit.row.quota_date, expiresAt, leaseToken,
      };
    })();
  }
  return enqueue(jobCardId, async () => {
    const row = byCard.get(jobCardId);
    if (!row || row.status !== 'reserved' || row.phase !== 'awaiting_retry') return null;
    const end = Date.parse(shanghaiDayEnd(row.quotaDate));
    if (now >= end || Date.parse(row.expiresAt) <= now) return null;
    row.phase = 'running';
    row.leaseToken = crypto.randomUUID();
    row.expiresAt = new Date(Math.min(now + LEASE_MS, end)).toISOString();
    return { ...row };
  });
}

/**
 * 结算。status=reserved 且 lease_token 相符且 expires_at>now 才入账。
 * apply 在同一把锁里跑，清理不能插进来。
 */
export function settlePrepReservation(
  jobCardId: string,
  token: string,
  now: number,
  apply: () => Promise<void>,
): Promise<boolean> {
  if (boundReservationRepo()) {
    return (async () => {
      const hit = await activeRow(jobCardId);
      if (!hit || hit.row.lease_token !== token) return false;
      const nowIso = new Date(now).toISOString();
      if (!(await hit.repo.settle(hit.row.user_id, hit.row.id, token, nowIso))) return false;
      const local = paint(jobCardId, { status: 'settled' });
      try { await apply(); } catch (err) { if (local) local.status = 'reserved'; throw err; }
      return true;
    })();
  }
  return enqueue(jobCardId, async () => {
    const row = byCard.get(jobCardId);
    if (!row || !leaseOpen(row, token, now)) return false;
    row.status = 'settled';
    try {
      await apply();
    } catch (err) {
      row.status = 'reserved';
      throw err;
    }
    return true;
  });
}

/** 只释放 reserved 且 expires_at<=now。未过期或已终态返回 false，不改额度。 */
export function releaseExpiredPrepReservation(
  jobCardId: string,
  now: number,
  apply: () => Promise<void>,
): Promise<boolean> {
  if (boundReservationRepo()) {
    return (async () => {
      const hit = await activeRow(jobCardId);
      if (!hit || Date.parse(hit.row.expires_at ?? '') > now) return false;
      if (!(await hit.repo.releaseExpired(hit.row.id, new Date(now).toISOString()))) return false;
      const local = byCard.get(jobCardId);
      const prev = local?.releaseReason;
      if (local && local.status === 'reserved') Object.assign(local, { status: 'released', releaseReason: 'expired' });
      try { await apply(); } catch (err) { if (local) Object.assign(local, { status: 'reserved', releaseReason: prev }); throw err; }
      return true;
    })();
  }
  return enqueue(jobCardId, async () => {
    const row = byCard.get(jobCardId);
    if (!row || row.status !== 'reserved' || Date.parse(row.expiresAt) > now) return false;
    const prevReason = row.releaseReason;
    row.status = 'released';
    row.releaseReason = 'expired';
    try {
      await apply();
    } catch (err) {
      row.status = 'reserved';
      row.releaseReason = prevReason;
      throw err;
    }
    return true;
  });
}

/**
 * 步骤落库。无令牌照常写。令牌不符、已释放或已过期则不写。
 * 同一令牌在 settled 之后仍可写步骤 3。settle 与写入同一把锁。
 */
export function commitPrepStep<T>(input: {
  jobCardId: string;
  token: string | null;
  now: number;
  allowSettled?: boolean;
  settle?: () => Promise<void>;
  write: () => Promise<T>;
}): Promise<{ ok: true; value: T } | { ok: false }> {
  if (!input.token) {
    return input.write().then(async (value) => {
      if (input.settle) await input.settle();
      return { ok: true as const, value };
    });
  }
  return enqueue(input.jobCardId, async () => {
    const row = byCard.get(input.jobCardId);
    if (!row || row.leaseToken !== input.token) return { ok: false as const };
    const open = leaseOpen(row, input.token, input.now);
    const settledSame = input.allowSettled === true && row.status === 'settled';
    if (input.settle) {
      if (!open) return { ok: false as const };
      const value = await input.write();
      row.status = 'settled';
      try {
        await input.settle();
      } catch (err) {
        row.status = 'reserved';
        throw err;
      }
      return { ok: true as const, value };
    }
    if (!open && !settledSame) return { ok: false as const };
    return { ok: true as const, value: await input.write() };
  });
}

export function takePrepDiscarded(jobCardId: string): boolean {
  return discarded.delete(jobCardId);
}

/**
 * 迟到结果丢弃。kind 由调用方按本轮配额语义传入。
 * 不从 step 推导，也不在这里假定以后每次都是同一种 kind。
 */
export async function logLatePrepResult(
  repo: Repo,
  userId: string,
  jobCardId: string,
  step: string,
  kind: string,
): Promise<void> {
  discarded.add(jobCardId);
  await trackServerEvent(repo, userId, 'late_result_discarded', {
    job_card_id: jobCardId,
    kind,
    step,
  });
}

export function markPrepSettled(jobCardId: string): void {
  const row = byCard.get(jobCardId);
  if (!row || row.status !== 'reserved') return;
  row.status = 'settled';
}

export function markPrepReleased(jobCardId: string, reason: string): void {
  const row = byCard.get(jobCardId);
  if (!row || row.status !== 'reserved') return;
  row.status = 'released';
  row.releaseReason = reason;
}

/** expires_at <= now 的 reserved。调用方负责退 quota_usage，本函数不改行。 */
export function expiredPrepReservationIds(now: Date): string[] {
  const t = now.getTime();
  const ids: string[] = [];
  for (const row of byCard.values()) {
    if (row.status !== 'reserved') continue;
    const exp = Date.parse(row.expiresAt);
    if (Number.isNaN(exp) || exp > t) continue;
    ids.push(row.jobCardId);
  }
  return ids;
}
