import 'server-only';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';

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
  releaseReason?: string;
}

const byCard = new Map<string, PrepReservation>();

export function clearPrepReservations(): void {
  byCard.clear();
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
}): PrepReservation {
  const quotaDate = shanghaiDate(input.acceptedAt);
  const row: PrepReservation = {
    jobCardId: input.jobCardId,
    userId: input.userId,
    status: 'reserved',
    phase: 'running',
    acceptedAt: input.acceptedAt.toISOString(),
    quotaDate,
    expiresAt: runningExpiresAt(input.acceptedAt, quotaDate),
  };
  byCard.set(input.jobCardId, row);
  return { ...row };
}

/**
 * 步骤 2 失败：保持 reserved，phase=awaiting_retry，expires_at=受理日上海 24:00。
 * 不改 used / reserved。受理日取 quotaDate，不用失败当时的日历日。
 */
export function markPrepStep2Failed(jobCardId: string): PrepReservation | null {
  const row = byCard.get(jobCardId);
  if (!row || row.status !== 'reserved') return null;
  row.phase = 'awaiting_retry';
  row.expiresAt = shanghaiDayEnd(row.quotaDate);
  return { ...row };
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
