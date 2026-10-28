import 'server-only';
import type { Ctx } from '@/server/kb/context';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import { trackPrepEvent } from '@/server/kb/services/events';
import { HttpError, notFound } from '@/server/http/respond';
import { getJobCard, prepCardDb, type PrepCardDb } from '@/server/prep/cards';
import {
  assertCircuitClosed,
  breakdownHold,
  JOBPREP_RATE,
  jobprepRateKey,
} from '@/server/prep/breakdown';
import { generateChecklist } from '@/server/prep/checklist';
import { generateMatch } from '@/server/prep/match-service';
import type { JobCardRow } from '@/server/prep/repo/types';
import { TEST_CONFIG_KEYS } from '@/server/testConfig/keys';
import { resolveConfig } from '@/server/testConfig/resolve';
import { getTestConfigStore } from '@/server/testConfig/store';

const FIFTEEN_MIN = 15 * 60 * 1000;

/**
 * 对齐 0003 quota_retry_start / quota_step2_failed。
 * 现有 jobprep 记在 quota_usage，没有 quota_reservation 行，所以账本放在进程内。
 */
interface Reservation {
  userId: string;
  jobCardId: string;
  quotaDate: string;
  status: 'reserved' | 'settled' | 'released';
  phase: 'running' | 'awaiting_retry';
  leaseToken: string;
  expiresAt: number;
  startedExpiresAt: number | null;
  step2FailedAt: string | null;
  releaseReason: 'retry_expired' | null;
}

const reservations = new Map<string, Reservation>();
const cardRetries = new Map<string, number>();
const userRetries = new Map<string, number>();

export function clearRetryLedger(): void {
  reservations.clear();
  cardRetries.clear();
  userRetries.clear();
}
export function retryReservation(jobCardId: string): Reservation | null {
  const row = reservations.get(jobCardId);
  return row ? { ...row } : null;
}

const dayEndMs = (quotaDate: string) => Date.parse(shanghaiDayEnd(quotaDate));
const tally = (map: Map<string, number>, key: string) => map.get(key) ?? 0;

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

/** 步骤 2 失败后的预留。受理日用该步写入时的 updated_at，expires 为当日 24:00。 */
function adoptStep2(userId: string, row: JobCardRow): Reservation {
  const prev = reservations.get(row.id);
  if (prev) return prev;
  const quotaDate = shanghaiDate(new Date(row.updated_at));
  const created: Reservation = {
    userId,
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
  return created;
}

async function releaseExpired(ctx: Ctx, rec: Reservation): Promise<void> {
  if (rec.status !== 'reserved') return;
  const live = breakdownHold(rec.jobCardId);
  if (live) await live.release();
  else await ctx.repo.releaseQuota(rec.userId, 'jobprep_daily', rec.quotaDate);
  rec.status = 'released';
  rec.releaseReason = 'retry_expired';
}

async function expired(ctx: Ctx, rec: Reservation, nowMs: number): Promise<boolean> {
  if (rec.releaseReason === 'retry_expired') return true;
  if (
    rec.status !== 'reserved' ||
    rec.phase !== 'awaiting_retry' ||
    nowMs < dayEndMs(rec.quotaDate)
  )
    return false;
  await releaseExpired(ctx, rec);
  return true;
}

function quotaRetryStart(rec: Reservation, nowMs: number): void {
  if (
    rec.status !== 'reserved' ||
    rec.phase !== 'awaiting_retry' ||
    nowMs >= dayEndMs(rec.quotaDate)
  )
    return;
  const expiresAt = Math.min(nowMs + FIFTEEN_MIN, dayEndMs(rec.quotaDate));
  rec.leaseToken = crypto.randomUUID();
  rec.phase = 'running';
  rec.expiresAt = expiresAt;
  rec.startedExpiresAt = expiresAt;
}

function quotaStep2Failed(rec: Reservation, token: string, nowMs: number): void {
  if (rec.status !== 'reserved' || rec.leaseToken !== token || rec.expiresAt <= nowMs) return;
  rec.phase = 'awaiting_retry';
  rec.leaseToken = crypto.randomUUID();
  rec.step2FailedAt = new Date(nowMs).toISOString();
  rec.expiresAt = dayEndMs(rec.quotaDate);
}

async function settleOnce(ctx: Ctx, rec: Reservation): Promise<void> {
  if (rec.status !== 'reserved') return;
  const live = breakdownHold(rec.jobCardId);
  if (live) await live.settle();
  else {
    const limits = await ctx.repo.getQuotaLimits(rec.userId);
    await ctx.repo.settleQuota(
      rec.userId,
      'jobprep_daily',
      rec.quotaDate,
      limits.jobprep_daily ?? 0,
    );
  }
  rec.status = 'settled';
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
    await generateMatch(ctx, id, { charge: false, requireReady: false });
    matched = await db.repo.get(ctx.userId, id);
  } catch (e) {
    quotaStep2Failed(rec, token, ctx.clock.now().getTime());
    throw e;
  }
  if (!matched) throw notFound();
  if (matched.step_status.match !== 'ok') {
    if (matched.step_status.plan !== 'skipped') {
      await db.repo.applyPlan(ctx.userId, id, {
        step_status: { ...matched.step_status, plan: 'skipped' },
        progress: 0,
      });
    }
    quotaStep2Failed(rec, token, ctx.clock.now().getTime());
    return getJobCard(ctx, db, id);
  }
  await settleOnce(ctx, rec);
  return generateChecklist(ctx, db, id);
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
  const hold = step2 ? adoptStep2(ctx.userId, row) : null;
  if (hold?.status === 'reserved' && hold.phase === 'running' && hold.expiresAt > nowMs) {
    throw new HttpError('TASK_IN_PROGRESS', '这一步正在重试', { phase: 'running' });
  }
  if (hold && (await expired(ctx, hold, nowMs))) {
    throw new HttpError('RETRY_EXPIRED', '受理日已过，不能再重试此步');
  }
  const day = shanghaiDate(new Date(nowMs));
  const secrets = [row.jd_text ?? '', row.resume_snapshot ?? '', row.self_intro ?? ''];
  if (tally(cardRetries, `${row.id}:${day}`) >= (await limitOf(ctx, 'job_step_retry_daily'))) {
    await deny(ctx, row, 'card', secrets);
  }
  if (
    tally(userRetries, `${ctx.userId}:${day}`) >= (await limitOf(ctx, 'job_step_retry_user_daily'))
  ) {
    await deny(ctx, row, 'user', secrets);
  }
  await assertRate(ctx);
  cardRetries.set(`${row.id}:${day}`, tally(cardRetries, `${row.id}:${day}`) + 1);
  userRetries.set(`${ctx.userId}:${day}`, tally(userRetries, `${ctx.userId}:${day}`) + 1);
  if (hold) quotaRetryStart(hold, nowMs);
  await trackPrepEvent(
    ctx.repo,
    ctx.userId,
    'jd_analyze_step_retry',
    { step: step2 ? 'match' : 'plan' },
    secrets,
  );
  if (hold) return runStep2(ctx, db, row.id, hold);
  return generateChecklist(ctx, db, row.id);
}
