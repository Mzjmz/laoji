import 'server-only';
import type { components } from '@/api/generated/schema';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { trackPrepEvent } from '@/server/kb/services/events';
import { HttpError, notFound } from '@/server/http/respond';
import { PrepCardDb } from '@/server/prep/cards';
import {
  breakdownCards,
  breakdownHold,
  generateBreakdown,
  toJobCard,
} from '@/server/prep/breakdown';
import { generateChecklist } from '@/server/prep/checklist';
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import {
  expiredPrepReservationIds,
  logLatePrepResult,
  markPrepSettled,
  markPrepStep2Failed,
  notePrepStep2Failed,
  prepReservation,
  releaseExpiredPrepReservation,
  rotatePrepReservation,
  settlePrepReservation,
  takePrepDiscarded,
} from '@/server/prep/reservation';
import type { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { JobCardRepo, JobCardRow } from '@/server/prep/repo/types';
import {
  boundReservationRepo,
  SupabasePrepReservationRepo,
  type PrepReservationRepo,
} from '@/server/prep/reservation-supabase';

type JobCard = components['schemas']['JobCard'];

/** 0002：active_uq (kind, job_card_id) where reserved，另有 idem_key 唯一。0003 没有这条索引。 */
export type PrepQuotaKind = 'jobprep_daily' | 'questions_daily';
export type ReservationPhase = 'running' | 'awaiting_retry';
type ReservationStatus = 'reserved' | 'settled' | 'released';
type ReleaseReason =
  | 'step1_failed'
  | 'expired'
  | 'card_deleted'
  | 'retry_exhausted'
  | 'retry_expired'
  | 'user_regenerate'
  | 'failed';

export interface PrepReservation {
  id: string;
  user_id: string;
  job_card_id: string | null;
  kind: PrepQuotaKind;
  task_id: string;
  idem_key: string;
  status: ReservationStatus;
  phase: ReservationPhase;
  quota_date: string;
  release_reason: ReleaseReason | null;
}

export class PrepIndexConflict extends Error {
  readonly name = 'PrepIndexConflict';
  readonly code = '23505' as const;
  constructor(readonly index: 'quota_reservation_active_uq' | 'quota_reservation_idem_key_key') {
    super(index);
  }
}

export function prepIdemKey(kind: string, jobCardId: string | null, taskId: string): string {
  return `${kind}:${jobCardId ?? '-'}:${taskId}`;
}

export class MemoryPrepReservationRepo {
  readonly rows: PrepReservation[] = [];

  tally(
    userId: string,
    quotaDate: string,
    kind: PrepQuotaKind,
  ): { used: number; reserved: number } {
    let used = 0;
    let reserved = 0;
    for (const row of this.rows) {
      if (row.user_id !== userId || row.quota_date !== quotaDate || row.kind !== kind) continue;
      if (row.status === 'settled') used += 1;
      else if (row.status === 'reserved') reserved += 1;
    }
    return { used, reserved };
  }

  findByIdem(idem: string): PrepReservation | null {
    return this.rows.find((row) => row.idem_key === idem) ?? null;
  }

  findActive(kind: PrepQuotaKind, jobCardId: string): PrepReservation | null {
    return (
      this.rows.find(
        (row) => row.status === 'reserved' && row.kind === kind && row.job_card_id === jobCardId,
      ) ?? null
    );
  }

  insert(row: PrepReservation): PrepReservation {
    if (this.rows.some((item) => item.idem_key === row.idem_key)) {
      throw new PrepIndexConflict('quota_reservation_idem_key_key');
    }
    if (
      row.status === 'reserved' &&
      row.job_card_id != null &&
      this.findActive(row.kind, row.job_card_id)
    ) {
      throw new PrepIndexConflict('quota_reservation_active_uq');
    }
    const stored = { ...row };
    this.rows.push(stored);
    return stored;
  }

  /** 撤销刚插入的预留。按 id 删掉那一行。 */
  delete(id: string): void {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index >= 0) this.rows.splice(index, 1);
  }
}

export interface AdmitInput {
  userId: string;
  jobCardId: string;
  kind: PrepQuotaKind;
  taskId: string;
  quotaDate: string;
  limit: number;
}

export interface AdmitResult {
  reservation: PrepReservation;
  reused: boolean;
  regenerated: boolean;
  undo?: () => void | Promise<void>;
}

type ReservationBook = MemoryPrepReservationRepo | SupabasePrepReservationRepo;
let book: ReservationBook | null = null;

export function prepReservations(): ReservationBook {
  if (book) return book;
  const live = boundReservationRepo();
  if (live) return live;
  book = new MemoryPrepReservationRepo();
  return book;
}

export function setPrepReservations(next: ReservationBook | null): void {
  book = next;
  SupabasePrepReservationRepo.bound = next instanceof SupabasePrepReservationRepo ? next : null;
}

type AdmitRepo = Pick<
  PrepReservationRepo,
  'tally' | 'findByIdem' | 'findActive' | 'insert' | 'delete'
>;

const TASK_IN_PROGRESS = () =>
  new HttpError('TASK_IN_PROGRESS', '这张卡正在生成中，请等这次完成后再操作，本次不扣次数。', {
    phase: 'running',
  });

async function reserveNew(
  repo: AdmitRepo,
  input: AdmitInput,
  idem: string,
): Promise<PrepReservation> {
  const tally = await repo.tally(input.userId, input.quotaDate, input.kind);
  if (tally.used + tally.reserved >= input.limit) {
    throw new HttpError('QUOTA_EXCEEDED', '今天的次数用完了，明天 0 点（北京时间）恢复', {
      key: input.kind,
      limit: input.limit,
      remaining: 0,
      reset_at: shanghaiDayEnd(input.quotaDate),
    });
  }
  return repo.insert({
    id: crypto.randomUUID(),
    user_id: input.userId,
    job_card_id: input.jobCardId,
    kind: input.kind,
    task_id: input.taskId,
    idem_key: idem,
    status: 'reserved',
    phase: 'running',
    quota_date: input.quotaDate,
    release_reason: null,
  });
}

async function quotaRegenerate(
  repo: AdmitRepo,
  old: PrepReservation,
  input: AdmitInput,
  idem: string,
): Promise<AdmitResult> {
  if (old.status !== 'reserved' || old.phase !== 'awaiting_retry') {
    throw new Error('not_awaiting_retry');
  }
  if (repo instanceof SupabasePrepReservationRepo) {
    const extra = old as PrepReservation & { lease_token?: string; expires_at?: string };
    const exp = Date.parse(extra.expires_at ?? '');
    const stamp = new Date((Number.isNaN(exp) ? Date.now() : exp) - 1).toISOString();
    const released = await repo.release(
      old.user_id,
      old.id,
      extra.lease_token ?? '',
      'user_regenerate',
      stamp,
    );
    if (!released) throw new Error('not_awaiting_retry');
    try {
      const created = await reserveNew(repo, input, idem);
      return {
        reservation: created,
        reused: false,
        regenerated: true,
        undo: () => repo.delete(created.id),
      };
    } catch (err) {
      await repo.restoreReserved(old.id);
      throw err;
    }
  }
  const snap: PrepReservation = { ...old };
  old.status = 'released';
  old.release_reason = 'user_regenerate';
  try {
    const created = await reserveNew(repo, input, idem);
    return {
      reservation: created,
      reused: false,
      regenerated: true,
      undo() {
        void repo.delete(created.id);
        Object.assign(old, snap);
      },
    };
  } catch (err) {
    Object.assign(old, snap);
    throw err;
  }
}

export async function admitPrepGenerate(repo: AdmitRepo, input: AdmitInput): Promise<AdmitResult> {
  const idem = prepIdemKey(input.kind, input.jobCardId, input.taskId);
  const same = await repo.findByIdem(idem);
  if (same) return { reservation: same, reused: true, regenerated: false };
  const active = await repo.findActive(input.kind, input.jobCardId);
  if (active?.phase === 'running') throw TASK_IN_PROGRESS();
  if (active?.phase === 'awaiting_retry') return quotaRegenerate(repo, active, input, idem);
  try {
    return { reservation: await reserveNew(repo, input, idem), reused: false, regenerated: false };
  } catch (err) {
    if (err instanceof PrepIndexConflict && err.index === 'quota_reservation_active_uq') {
      const winner = await repo.findActive(input.kind, input.jobCardId);
      if (winner?.phase === 'awaiting_retry') return quotaRegenerate(repo, winner, input, idem);
      throw TASK_IN_PROGRESS();
    }
    if (err instanceof PrepIndexConflict && err.index === 'quota_reservation_idem_key_key') {
      const again = await repo.findByIdem(idem);
      if (again) return { reservation: again, reused: true, regenerated: false };
    }
    throw err;
  }
}

async function releaseReservation(id: string, reason: ReleaseReason): Promise<void> {
  const repo = prepReservations();
  if (repo instanceof SupabasePrepReservationRepo) {
    await repo.patchReserved(id, { status: 'released', release_reason: reason });
    return;
  }
  const row = repo.rows.find((item) => item.id === id);
  if (!row || row.status !== 'reserved') return;
  row.status = 'released';
  row.release_reason = reason;
}

async function syncReservation(id: string, row: JobCardRow | null): Promise<void> {
  const repo = prepReservations();
  const lease = row ? prepReservation(row.id) : undefined;
  const patch: Partial<Pick<PrepReservation, 'status' | 'phase' | 'release_reason'>> = {};
  if (lease?.status === 'released') {
    patch.status = 'released';
    patch.release_reason = lease.releaseReason === 'expired' ? 'expired' : 'failed';
  } else if (lease?.status === 'settled') patch.status = 'settled';
  else if (!row || row.step_status.breakdown !== 'ok') {
    patch.status = 'released';
    patch.release_reason = 'step1_failed';
  } else if (row.step_status.match !== 'ok') patch.phase = 'awaiting_retry';
  else patch.status = 'settled';
  if (repo instanceof SupabasePrepReservationRepo) {
    await repo.patchReserved(id, patch);
    return;
  }
  const saved = repo.rows.find((item) => item.id === id);
  if (!saved || saved.status !== 'reserved') return;
  Object.assign(saved, patch);
}

function cards(routeRepo?: JobCardRepo): JobCardRepo {
  const repo = breakdownCards(routeRepo);
  setMatchCards(repo);
  return repo;
}

/** 步骤 2 失败：步骤 3 标 skipped，不调用模型。预留保持 reserved，到期改为受理日 24:00。 */
async function skipPlan(
  repo: JobCardRepo,
  ctx: Ctx,
  id: string,
  token: string | null,
): Promise<JobCard> {
  const now = ctx.clock.now().getTime();
  const noted = token
    ? await notePrepStep2Failed(id, token, now)
    : markPrepStep2Failed(id) !== null;
  if (!noted) {
    await logLatePrepResult(ctx.repo, ctx.userId, id, 'match', 'jobprep_daily');
    const current = await repo.get(ctx.userId, id);
    if (!current) throw notFound();
    return toJobCard(current);
  }
  const row = await repo.get(ctx.userId, id);
  if (!row) throw notFound();
  await repo.updateStepStatus(ctx.userId, id, {
    breakdown: 'ok',
    match: 'failed',
    plan: 'skipped',
  });
  await repo.applyPlan(ctx.userId, id, { progress: 0 });
  const saved = await repo.get(ctx.userId, id);
  if (!saved) throw notFound();
  return toJobCard(saved);
}

/** 步骤 2 成功才入账。与结果写入同一把锁时，这里看到已结算就返回。 */
async function settleStep2(jobCardId: string, token: string | null, now: number): Promise<void> {
  if (prepReservation(jobCardId)?.status === 'settled') return;
  const apply = async () => {
    const hold = breakdownHold(jobCardId);
    if (hold) await hold.settle();
  };
  if (!token) {
    await apply();
    markPrepSettled(jobCardId);
    return;
  }
  await settlePrepReservation(jobCardId, token, now, apply);
}

/**
 * 内存里的过期清理，对齐 quota_release_expired，不走 pg_cron。
 * 只释放 expires_at <= now 的 reserved。partial 的到期是受理日 24:00，过 15 分钟仍留着。
 * 与结算共用一把锁，已经 settled 的不再释放。
 */
export async function releaseExpiredPrepReservations(now: Date): Promise<number> {
  const ids = expiredPrepReservationIds(now);
  let released = 0;
  for (const id of ids) {
    const won = await releaseExpiredPrepReservation(id, now.getTime(), async () => {
      const hold = breakdownHold(id);
      if (hold) await hold.release();
    });
    if (won) released += 1;
  }
  return released;
}

/** 截止时刻只补到还没带 deadlineAt 的网关调用。未传时原样返回。 */
function withDeadline(ctx: Ctx, deadlineAt: number | undefined): Ctx {
  if (deadlineAt == null || !Number.isFinite(deadlineAt)) return ctx;
  const chat = ctx.llm.chat.bind(ctx.llm);
  const stream = ctx.llm.stream.bind(ctx.llm);
  return {
    ...ctx,
    llm: {
      chat: (req) => chat(req.deadlineAt == null ? { ...req, deadlineAt } : req),
      stream: (req) => stream(req.deadlineAt == null ? { ...req, deadlineAt } : req),
    },
  };
}

function runPlan(ctx: Ctx, repo: JobCardRepo, jobCardId: string) {
  const lease = prepReservation(jobCardId);
  // 步骤 3 只调用 get / applyPlan。构造器参数仍标成内存仓库，运行时就是这份 JobCardRepo。
  return generateChecklist(ctx, new PrepCardDb(repo as MemoryJobCardRepo), jobCardId, {
    leaseToken: lease?.leaseToken ?? null,
  });
}

/**
 * 步骤 2 成功 → 结算一次再跑步骤 3。
 * 步骤 2 失败 → 步骤 3 skipped，不计次。步骤 3 失败不再动配额。
 */
async function runFromMatch(ctx: Ctx, repo: JobCardRepo, jobCardId: string) {
  const lease = prepReservation(jobCardId);
  const token = lease?.status === 'reserved' ? lease.leaseToken : null;
  const now = ctx.clock.now().getTime();
  await generateMatch(ctx, jobCardId, {
    charge: false,
    requireReady: false,
    leaseToken: token,
    repo,
    settleHold: token
      ? async () => {
          const hold = breakdownHold(jobCardId);
          if (hold) await hold.settle();
        }
      : undefined,
  });
  if (token && takePrepDiscarded(jobCardId)) {
    const current = await repo.get(ctx.userId, jobCardId);
    if (!current) throw notFound();
    return toJobCard(current);
  }
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  if (row.step_status.match !== 'ok') return skipPlan(repo, ctx, jobCardId, token);
  await settleStep2(jobCardId, token, now);
  return runPlan(ctx, repo, jobCardId);
}

function skillCount(row: JobCardRow): number {
  const skills = row.breakdown_json?.skills;
  return Array.isArray(skills) ? skills.length : 0;
}

/**
 * 整轮三步都成功才记 jd_analyze_done。失败、partial、迟到丢弃时分析状态不是 ready，不记。
 * 重放已完成的 taskId 走 reused，不会进到这里。事件写失败只记 code，不丢掉岗位卡，也不再动配额。
 */
async function recordAnalyzeDone(
  ctx: Ctx,
  repo: JobCardRepo,
  jobCardId: string,
  startedMs: number,
): Promise<void> {
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row || row.analyze_status !== 'ready') return;
  const step = row.step_status;
  if (step.breakdown !== 'ok' || step.match !== 'ok' || step.plan !== 'ok') return;
  const duration_ms = Math.max(0, ctx.clock.now().getTime() - startedMs);
  try {
    await trackPrepEvent(
      ctx.repo,
      ctx.userId,
      'jd_analyze_done',
      { job_card_id: jobCardId, duration_ms, skill_count: skillCount(row) },
      [row.jd_text ?? '', row.resume_snapshot ?? '', row.self_intro ?? ''],
    );
  } catch {
    console.error(JSON.stringify({ code: 'EVENT_WRITE_FAILED', name: 'jd_analyze_done' }));
  }
}

/** 步骤 1→2→3。同卡同类 reserved 且 phase=running 时直接 409，不预留、不调模型。 */
export async function runPrepPipeline(
  ctx: Ctx,
  jobCardId: string,
  taskId = crypto.randomUUID(),
  routeRepo?: JobCardRepo,
  opts?: { deadlineAt?: number },
) {
  const runCtx = withDeadline(ctx, opts?.deadlineAt);
  const repo = cards(routeRepo);
  const quotaDate = shanghaiDate(ctx.clock.now());
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const admitted = await admitPrepGenerate(prepReservations(), {
    userId: ctx.userId,
    jobCardId,
    kind: 'jobprep_daily',
    taskId,
    quotaDate,
    limit: limits.jobprep_daily ?? 0,
  });
  if (admitted.reused) {
    const row = await repo.get(ctx.userId, jobCardId);
    if (!row) throw notFound();
    return toJobCard(row);
  }
  const startedMs = runCtx.clock.now().getTime();
  let releasedHold = false;
  if (admitted.regenerated) {
    const hold = breakdownHold(jobCardId);
    if (hold) {
      await hold.release();
      releasedHold = true;
    }
  }
  let started = false;
  try {
    const first = await generateBreakdown(runCtx, jobCardId, {
      deadlineAt: opts?.deadlineAt,
      repo,
    });
    started = true;
    if (first.step_status?.breakdown !== 'ok') {
      await releaseReservation(admitted.reservation.id, 'step1_failed');
      return first;
    }
    const out = await runFromMatch(runCtx, repo, jobCardId);
    await syncReservation(admitted.reservation.id, await repo.get(ctx.userId, jobCardId));
    await recordAnalyzeDone(runCtx, repo, jobCardId, startedMs);
    return out;
  } catch (err) {
    if (!started && admitted.undo) {
      await admitted.undo();
      if (releasedHold) await ctx.repo.reserveQuota(ctx.userId, 'jobprep_daily', quotaDate);
    } else if (!started) {
      await releaseReservation(admitted.reservation.id, 'failed');
    }
    throw err;
  }
}

/**
 * 只重跑失败步。步骤 2 失败则重跑 2 和 3，成功时结算一次（若尚未结算）。
 * 步骤 3 失败只跑 3，不释放、不再扣。重试把预留 phase 改回 running。
 */
export async function retryPrepPipeline(ctx: Ctx, jobCardId: string, routeRepo?: JobCardRepo) {
  const repo = cards(routeRepo);
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) throw notFound();
  if (row.analyze_status !== 'partial') {
    throw new HttpError('STATE_CONFLICT', '只有部分失败可以重试', { reason: 'not_partial' });
  }
  const startedMs = ctx.clock.now().getTime();
  const lease = prepReservation(jobCardId);
  if (
    row.step_status.match !== 'ok' &&
    lease?.status === 'reserved' &&
    lease.phase === 'awaiting_retry'
  ) {
    await rotatePrepReservation(jobCardId, ctx.clock.now().getTime());
  }
  const ledger = prepReservations();
  const active = await ledger.findActive('jobprep_daily', jobCardId);
  if (active?.phase === 'awaiting_retry') {
    if (ledger instanceof SupabasePrepReservationRepo) {
      await ledger.patchReserved(active.id, { phase: 'running' });
    } else active.phase = 'running';
  }
  const out =
    row.step_status.match !== 'ok'
      ? await runFromMatch(ctx, repo, jobCardId)
      : await runPlan(ctx, repo, jobCardId);
  if (active) await syncReservation(active.id, await repo.get(ctx.userId, jobCardId));
  await recordAnalyzeDone(ctx, repo, jobCardId, startedMs);
  return out;
}
