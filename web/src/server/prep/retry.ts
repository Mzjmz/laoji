import 'server-only';
import type { Ctx } from '@/server/kb/context';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import { trackPrepEvent } from '@/server/kb/services/events';
import { HttpError, notFound } from '@/server/http/respond';
import type { JobprepRetryReservation, ReservationReleaseReason } from '@/server/kb/repo/types';
import { getJobCard, prepCardDb, type PrepCardDb } from '@/server/prep/cards';
import {
  assertCircuitClosed,
  breakdownHold,
  JOBPREP_RATE,
  jobprepRateKey,
} from '@/server/prep/breakdown';
import { generateChecklist } from '@/server/prep/checklist';
import { generateMatch } from '@/server/prep/match-service';
import {
  notePrepStep2Failed,
  openPrepReservation,
  prepReservation,
  releaseExpiredPrepReservation,
  rotatePrepReservation,
  settlePrepReservation,
  takePrepDiscarded,
} from '@/server/prep/reservation';
import type { JobCardRow } from '@/server/prep/repo/types';
import { TEST_CONFIG_KEYS } from '@/server/testConfig/keys';
import { resolveConfig } from '@/server/testConfig/resolve';
import { getTestConfigStore } from '@/server/testConfig/store';

/** 每用户每天。quota_usage.key 没有枚举，GET /quota 只返回六项正式键。 */
export const JOB_STEP_RETRY_USER_KEY = 'job_step_retry_user';
/** 每卡每天。卡 id 放在 key 里，不新增列。 */
export function jobStepRetryCardKey(jobCardId: string): string {
  return `job_step_retry_card:${jobCardId}`;
}

/**
 * 对齐 0003 quota_retry_start / quota_step2_failed 的列。
 * 岗位解析预留记在 quota_usage，没有 quota_reserve 行，所以账本单独 upsert 到 quota_reservation，
 * 不调用 quota_reserve / quota_finish（那两个会再改 quota_usage）。
 * 计数用 quota_usage.used，经 settleQuota(limit=0) 加一，不触发 warn80。
 * 下面的 Map 只缓存当次进程。重启后从 repo 读。
 */
interface Reservation {
  id: string;
  userId: string;
  jobCardId: string;
  quotaDate: string;
  status: 'reserved' | 'settled' | 'released';
  phase: 'running' | 'awaiting_retry';
  leaseToken: string;
  expiresAt: number;
  /** 本次重试开始时的 expires。表上没有这一列。 */
  startedExpiresAt: number | null;
  step2FailedAt: string | null;
  releaseReason: ReservationReleaseReason | null;
}

const reservations = new Map<string, Reservation>();
/** 同卡重试在途互斥。has 与 add 之间不能有 await。 */
const inflight = new Set<string>();

/** 只清进程缓存。计数和账本在 repo 上。 */
export function clearRetryLedger(): void {
  reservations.clear();
  inflight.clear();
}
export function retryReservation(jobCardId: string): Reservation | null {
  const row = reservations.get(jobCardId);
  return row ? { ...row } : null;
}

const dayEndMs = (quotaDate: string) => Date.parse(shanghaiDayEnd(quotaDate));

function toRow(rec: Reservation): JobprepRetryReservation {
  return {
    id: rec.id,
    userId: rec.userId,
    jobCardId: rec.jobCardId,
    quotaDate: rec.quotaDate,
    status: rec.status,
    phase: rec.phase,
    leaseToken: rec.leaseToken,
    expiresAt: new Date(rec.expiresAt).toISOString(),
    step2FailedAt: rec.step2FailedAt,
    releaseReason: rec.releaseReason,
  };
}

function fromRow(row: JobprepRetryReservation, startedExpiresAt: number | null): Reservation {
  const expiresAt = Date.parse(row.expiresAt);
  if (Number.isNaN(expiresAt)) throw new Error('retry reservation row');
  return {
    id: row.id,
    userId: row.userId,
    jobCardId: row.jobCardId,
    quotaDate: row.quotaDate,
    status: row.status,
    phase: row.phase,
    leaseToken: row.leaseToken,
    expiresAt,
    startedExpiresAt,
    step2FailedAt: row.step2FailedAt,
    releaseReason: row.releaseReason,
  };
}

async function persist(ctx: Ctx, rec: Reservation): Promise<void> {
  reservations.set(rec.jobCardId, rec);
  await ctx.repo.saveJobprepRetryReservation(toRow(rec));
}

async function loadReservation(ctx: Ctx, jobCardId: string): Promise<Reservation | null> {
  const row = await ctx.repo.getJobprepRetryReservation(ctx.userId, jobCardId);
  if (!row) return null;
  const cached = reservations.get(jobCardId);
  const started = cached && cached.id === row.id ? cached.startedExpiresAt : null;
  const rec = fromRow(row, started);
  reservations.set(jobCardId, rec);
  return rec;
}

async function limitOf(ctx: Ctx, key: 'job_step_retry_daily' | 'job_step_retry_user_daily') {
  const value = await resolveConfig(key, ctx.userId, {
    store: getTestConfigStore(),
    now: () => ctx.clock.now().getTime(),
    base: async () => {
      const raw = (await ctx.repo.getPublicConfig())[key];
      return typeof raw === 'number' ? raw : undefined;
    },
  });
  return typeof value === 'number' ? Math.floor(value) : TEST_CONFIG_KEYS[key].default;
}

async function retryCounts(ctx: Ctx, jobCardId: string, day: string) {
  const rows = await ctx.repo.getQuotaUsage(ctx.userId, day);
  const used = (key: string) => rows.find((item) => item.key === key)?.used ?? 0;
  return { card: used(jobStepRetryCardKey(jobCardId)), user: used(JOB_STEP_RETRY_USER_KEY) };
}

/** limit=0：used+1，不写 quota_warn_log。 */
async function bumpRetry(ctx: Ctx, day: string, key: string): Promise<void> {
  await ctx.repo.settleQuota(ctx.userId, key, day, 0);
}

/** 步骤 2 失败后的预留。已有行沿用受理日，不跟卡的 updated_at 走。 */
async function adoptStep2(ctx: Ctx, row: JobCardRow): Promise<Reservation> {
  const prev = await loadReservation(ctx, row.id);
  if (prev) return prev;
  const quotaDate = shanghaiDate(new Date(row.updated_at));
  const created: Reservation = {
    id: crypto.randomUUID(),
    userId: ctx.userId,
    jobCardId: row.id,
    quotaDate,
    status: 'reserved',
    phase: 'awaiting_retry',
    leaseToken: crypto.randomUUID(),
    expiresAt: dayEndMs(quotaDate),
    startedExpiresAt: null,
    step2FailedAt: row.updated_at,
    releaseReason: null,
  };
  reservations.set(row.id, created);
  if (!prepReservation(row.id)) {
    openPrepReservation({
      jobCardId: row.id,
      userId: ctx.userId,
      acceptedAt: new Date(row.updated_at),
      phase: 'awaiting_retry',
      expiresAt: new Date(created.expiresAt).toISOString(),
      leaseToken: created.leaseToken,
    });
  } else {
    const live = prepReservation(row.id);
    if (live?.leaseToken) created.leaseToken = live.leaseToken;
    if (live) {
      created.phase = live.phase;
      created.status = live.status;
      created.expiresAt = Date.parse(live.expiresAt);
      created.quotaDate = live.quotaDate;
    }
  }
  await persist(ctx, created);
  return created;
}

async function applyQuota(ctx: Ctx, rec: Reservation, commit: boolean): Promise<void> {
  const live = breakdownHold(rec.jobCardId);
  if (commit) {
    if (live) await live.settle();
    else {
      const limits = await ctx.repo.getQuotaLimits(rec.userId);
      const limit = limits.jobprep_daily ?? 0;
      const rows = await ctx.repo.getQuotaUsage(rec.userId, rec.quotaDate);
      const row = rows.find((item) => item.key === 'jobprep_daily');
      // 没有预留且 used 已到上限：这一轮没有可结的次数，不再补计。
      if ((row?.reserved ?? 0) <= 0 && (row?.used ?? 0) >= limit) return;
      await ctx.repo.settleQuota(rec.userId, 'jobprep_daily', rec.quotaDate, limit);
    }
    return;
  }
  if (live) await live.release();
  else await ctx.repo.releaseQuota(rec.userId, 'jobprep_daily', rec.quotaDate);
}

async function releaseExpired(ctx: Ctx, rec: Reservation, nowMs: number): Promise<void> {
  if (rec.status !== 'reserved') return;
  const won = await releaseExpiredPrepReservation(rec.jobCardId, nowMs, () =>
    applyQuota(ctx, rec, false),
  );
  if (!won) return;
  rec.status = 'released';
  rec.releaseReason = 'retry_expired';
  await persist(ctx, rec);
}

async function expired(ctx: Ctx, rec: Reservation, nowMs: number): Promise<boolean> {
  if (rec.releaseReason === 'retry_expired' || rec.releaseReason === 'expired') return true;
  if (
    rec.status !== 'reserved' ||
    rec.phase !== 'awaiting_retry' ||
    nowMs < dayEndMs(rec.quotaDate)
  )
    return false;
  await releaseExpired(ctx, rec, nowMs);
  return true;
}

async function quotaRetryStart(ctx: Ctx, rec: Reservation, nowMs: number): Promise<void> {
  if (
    rec.status !== 'reserved' ||
    rec.phase !== 'awaiting_retry' ||
    nowMs >= dayEndMs(rec.quotaDate)
  )
    return;
  const next = await rotatePrepReservation(rec.jobCardId, nowMs);
  if (!next) return;
  rec.leaseToken = next.leaseToken;
  rec.phase = 'running';
  rec.expiresAt = Date.parse(next.expiresAt);
  rec.startedExpiresAt = rec.expiresAt;
  await persist(ctx, rec);
}

async function quotaStep2Failed(
  ctx: Ctx,
  rec: Reservation,
  token: string,
  nowMs: number,
): Promise<boolean> {
  const ok = await notePrepStep2Failed(rec.jobCardId, token, nowMs);
  if (!ok) return false;
  const live = prepReservation(rec.jobCardId);
  rec.phase = 'awaiting_retry';
  rec.leaseToken = live?.leaseToken ?? rec.leaseToken;
  rec.step2FailedAt = new Date(nowMs).toISOString();
  rec.expiresAt = live ? Date.parse(live.expiresAt) : dayEndMs(rec.quotaDate);
  await persist(ctx, rec);
  return true;
}

async function settleOnce(ctx: Ctx, rec: Reservation, token: string, nowMs: number): Promise<void> {
  if (prepReservation(rec.jobCardId)?.status === 'settled') {
    rec.status = 'settled';
    return;
  }
  const ok = await settlePrepReservation(rec.jobCardId, token, nowMs, () =>
    applyQuota(ctx, rec, true),
  );
  if (!ok) return;
  rec.status = 'settled';
  await persist(ctx, rec);
}

async function assertRate(ctx: Ctx): Promise<void> {
  const hit = await ctx.rateLimit({ key: jobprepRateKey(ctx.userId), ...JOBPREP_RATE });
  if (hit.ok) return;
  throw new HttpError(
    'RATE_LIMITED',
    '操作太频繁，请 1 分钟后再试',
    { scope: 'jobprep' },
    {
      'Retry-After': String(Math.max(1, hit.retryAfterSec)),
    },
  );
}

async function runStep2(ctx: Ctx, db: PrepCardDb, id: string, rec: Reservation) {
  const token = rec.leaseToken;
  let matched: JobCardRow | null;
  try {
    await generateMatch(ctx, id, {
      charge: false,
      requireReady: false,
      leaseToken: token,
      settleHold: () => applyQuota(ctx, rec, true),
    });
    if (takePrepDiscarded(id)) return getJobCard(ctx, db, id);
    matched = await db.repo.get(ctx.userId, id);
  } catch (e) {
    await quotaStep2Failed(ctx, rec, token, ctx.clock.now().getTime());
    throw e;
  }
  if (!matched) throw notFound();
  if (matched.step_status.match !== 'ok') {
    const noted = await quotaStep2Failed(ctx, rec, token, ctx.clock.now().getTime());
    if (!noted) return getJobCard(ctx, db, id);
    if (matched.step_status.plan !== 'skipped') {
      await db.repo.applyPlan(ctx.userId, id, {
        step_status: { ...matched.step_status, plan: 'skipped' },
        progress: 0,
      });
    }
    return getJobCard(ctx, db, id);
  }
  await settleOnce(ctx, rec, token, ctx.clock.now().getTime());
  return generateChecklist(ctx, db, id, { leaseToken: rec.leaseToken });
}

async function deny(
  ctx: Ctx,
  row: JobCardRow,
  scope: 'card' | 'user',
  secrets: string[],
): Promise<never> {
  await trackPrepEvent(
    ctx.repo,
    ctx.userId,
    'prep_retry_limit',
    { job_card_id: row.id, scope },
    secrets,
  );
  throw new HttpError('RETRY_LIMIT', '今天不能再重试此步', { scope });
}

/** 只重跑失败步。步骤 2 成功后自动跑步骤 3 并只结算一次；步骤 3 不改配额。不过 jobprep 上限。 */
export async function retryJobCard(ctx: Ctx, jobCardId: string) {
  await assertCircuitClosed();
  const db = prepCardDb();
  const row = await db.repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  if (row.analyze_status !== 'partial') {
    throw new HttpError('STATE_CONFLICT', '只有部分失败可以重试', { reason: 'not_partial' });
  }
  const step2 = row.step_status.match !== 'ok';
  const nowMs = ctx.clock.now().getTime();
  const hold = step2 ? await adoptStep2(ctx, row) : null;
  if (hold?.status === 'reserved' && hold.phase === 'running' && hold.expiresAt > nowMs) {
    throw new HttpError('TASK_IN_PROGRESS', '这一步正在重试', { phase: 'running' });
  }
  if (hold && (await expired(ctx, hold, nowMs))) {
    throw new HttpError('RETRY_EXPIRED', '受理日已过，不能再重试此步');
  }
  const day = shanghaiDate(new Date(nowMs));
  const secrets = [row.jd_text ?? '', row.resume_snapshot ?? '', row.self_intro ?? ''];
  const counts = await retryCounts(ctx, row.id, day);
  if (counts.card >= (await limitOf(ctx, 'job_step_retry_daily'))) {
    await deny(ctx, row, 'card', secrets);
  }
  if (counts.user >= (await limitOf(ctx, 'job_step_retry_user_daily'))) {
    await deny(ctx, row, 'user', secrets);
  }
  await assertRate(ctx);
  if (inflight.has(row.id)) {
    throw new HttpError('TASK_IN_PROGRESS', '这一步正在重试', { phase: 'running' });
  }
  inflight.add(row.id);
  try {
    await bumpRetry(ctx, day, jobStepRetryCardKey(row.id));
    await bumpRetry(ctx, day, JOB_STEP_RETRY_USER_KEY);
    if (hold) await quotaRetryStart(ctx, hold, nowMs);
    await trackPrepEvent(
      ctx.repo,
      ctx.userId,
      'jd_analyze_step_retry',
      { step: step2 ? 'match' : 'plan' },
      secrets,
    );
    if (hold) return await runStep2(ctx, db, row.id, hold);
    return await generateChecklist(ctx, db, row.id);
  } finally {
    inflight.delete(row.id);
  }
}
