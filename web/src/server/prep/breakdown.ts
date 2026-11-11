import 'server-only';
import type { components } from '@/api/generated/schema';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { toLlmHttpError } from '@/server/kb/llm';
import { trackPrepEvent } from '@/server/kb/services/events';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { rateLimit } from '@/server/http/rate-limit';
import { HttpError, notFound } from '@/server/http/respond';
import { LLMError } from '@/server/llm/types';
import { maskPiiPlaceholders } from '@/server/resume/redact';
import { prepCardDb } from '@/server/prep/cards';
import { getPrepDeps } from '@/server/prep/deps';
import {
  clearPrepReservations,
  openPrepReservation,
  publishPrepLease,
} from '@/server/prep/reservation';
import { type JobCardRepo, type JobCardRow, type StepStatus } from '@/server/prep/repo/types';
import { readPrepFlags } from '@/server/prep/flags';
import {
  acceptBreakdown,
  buildBreakdownRequest,
  prepFeaturesFromSnapshot,
  PrepSectionReject,
  projectBreakdown,
  type AcceptedBreakdown,
  type PrepFeatureSnapshot,
} from '@/server/prep/truth-strategy';

type JobCard = components['schemas']['JobCard'];
const TRACKS = ['tech_expert', 'biz_expert', 'general'] as const;

/** 受理时读到的开关。押题键缺省表示调用方没给，快照沿用卡上已有值。 */
type AcceptFlags = PrepFeatureSnapshot & { feature_questions_enabled?: boolean };

/**
 * 步骤 1 成功保持预留，失败（含 JSON 校验不通过）释放，不扣次。
 * 结算只在步骤 2 成功时由流水线做一次。本步不再 settle。
 */
let cards: JobCardRepo | null = null;
let readFlags: ((ctx: Ctx) => Promise<AcceptFlags>) | null = null;
const holds = new Map<string, { settle: () => Promise<unknown>; release: () => Promise<void> }>();

/** 本卡这一轮的预留。步骤 2 成功时 settle；已结算后再调不会多扣。 */
export function breakdownHold(jobCardId: string) {
  return holds.get(jobCardId);
}

/**
 * 与 LLMGateway 同一份熔断配置：circuit_enabled 且当日花费 ≥ daily_budget_usd 才算打开。
 * 未注入时按 MVP 默认关闭（circuit_enabled=false）。
 */
export type BreakdownCircuitConfig = {
  circuit_enabled: boolean;
  daily_budget_usd: number;
  spent_usd: number;
};
let readCircuit: (() => Promise<BreakdownCircuitConfig | null>) | null = null;

export function setBreakdownCards(repo: JobCardRepo | null): void {
  cards = repo;
  if (!repo) {
    holds.clear();
    clearPrepReservations();
  }
}

/**
 * PREP_REPO=supabase 时，路由把 getPrepDeps(req).repo 传给解析、匹配和流水线。
 * 未设置或 memory 时返回 undefined，三者继续用注入仓库。
 */
export function analysisRepoFor(req: Request): JobCardRepo | undefined {
  if (process.env.PREP_REPO !== 'supabase') return undefined;
  return getPrepDeps(req).repo;
}

export function breakdownCards(routeRepo?: JobCardRepo): JobCardRepo {
  if (process.env.PREP_REPO === 'supabase') {
    if (!routeRepo) throw new Error('PREP_REPO=supabase requires the route repo');
    return routeRepo;
  }
  return cards ?? prepCardDb().repo;
}
export function setBreakdownFlagReader(fn: ((ctx: Ctx) => Promise<AcceptFlags>) | null): void {
  readFlags = fn;
}
export function setBreakdownCircuitReader(
  fn: (() => Promise<BreakdownCircuitConfig | null>) | null,
): void {
  readCircuit = fn;
}

/** openapi 前置：熔断 → 脱敏 → 频控 → 预留。打开时不占每分钟名额，也不预留。 */
export async function assertCircuitClosed(): Promise<void> {
  const cfg = readCircuit ? await readCircuit() : null;
  if (!cfg?.circuit_enabled) return;
  if (cfg.spent_usd >= cfg.daily_budget_usd) {
    throw new HttpError('AI_CIRCUIT_OPEN', '服务繁忙，请稍后再试');
  }
}

function fail(field: string, reason: string): never {
  throw new PrepSectionReject(field, reason);
}

/** 核心解读、硬/软技能权重合计 70/30、三条发展线。开关关闭时真相局已由 acceptBreakdown 丢掉。 */
export function assertBreakdownCore(out: AcceptedBreakdown): AcceptedBreakdown {
  let hard = 0;
  let soft = 0;
  out.skills.forEach((skill, i) => {
    if (typeof skill?.name !== 'string' || skill.name.trim().length < 1) {
      fail(`skills[${i}].name`, 'must_be_string');
    }
    if (skill.kind !== 'hard' && skill.kind !== 'soft') fail(`skills[${i}].kind`, 'invalid_enum');
    if (!Number.isInteger(skill.weight) || skill.weight < 0 || skill.weight > 70) {
      fail(`skills[${i}].weight`, 'invalid');
    }
    if (skill.kind === 'hard') hard += skill.weight;
    else soft += skill.weight;
  });
  if (hard !== 70 || soft !== 30) fail('skills', 'weight_sum');
  const seen = new Set<string>();
  out.career_paths.forEach((path, i) => {
    if (!path || !TRACKS.includes(path.track)) fail(`career_paths[${i}].track`, 'invalid_enum');
    if (seen.has(path.track)) fail(`career_paths[${i}].track`, 'duplicate');
    seen.add(path.track);
    if (typeof path.desc !== 'string' || path.desc.trim().length < 1) {
      fail(`career_paths[${i}].desc`, 'min_length_1');
    }
  });
  return out;
}

export function phaseOf(row: JobCardRow): JobCard['phase'] {
  if (row.analyze_status === 'failed') return 'failed';
  if (row.analyze_status === 'ready') return 'done';
  if (row.analyze_status === 'partial') return 'awaiting_retry';
  return 'running';
}

export function toJobCard(row: JobCardRow): JobCard {
  const flags = prepFeaturesFromSnapshot(row.config_snapshot);
  const breakdown = projectBreakdown(row.breakdown_json, flags) as JobCard['breakdown'];
  return {
    id: row.id,
    phase: phaseOf(row),
    title: row.title,
    company: row.company,
    has_resume: row.resume_file_id != null,
    analyze_status: row.analyze_status,
    step_status: row.step_status,
    questions_status: row.questions_status,
    match_score: row.match_score,
    match_basis: row.match_basis,
    confidence: row.confidence,
    progress: row.progress,
    updated_at: row.updated_at,
    jd_text: row.jd_text ?? undefined,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    j14_free_regen_used: row.j14_free_regen_used,
    j14_free_pending: row.j14_free_pending,
    self_intro: row.self_intro,
    stale: row.stale,
    last_error: row.last_error,
    breakdown,
  };
}

/** 失败原因只留短枚举。模型报错原文可能含 JD，不能进 props。 */
function step1FailReason(e: unknown): string {
  if (e instanceof PrepSectionReject) return 'invalid_output';
  if (e instanceof LLMError) {
    if (e.code === 'AI_TIMEOUT') return 'timeout';
    if (e.code === 'AI_CIRCUIT_OPEN') return 'circuit_open';
  }
  return 'model_error';
}

/**
 * 步骤 1 失败：jd_analyze_step_fail + jd_analyze_fail（fail_reason=step1，与 mock 一致）。
 * 成功还不报 jd_analyze_done：那是整轮解析完成才记的。正文经 trackPrepEvent 丢掉。
 */
async function trackStep1Failure(
  ctx: Ctx,
  row: JobCardRow,
  startedMs: number,
  e: unknown,
): Promise<void> {
  const secrets = [row.jd_text ?? '', row.resume_snapshot ?? '', row.self_intro ?? ''];
  const duration_ms = Math.max(0, ctx.clock.now().getTime() - startedMs);
  await trackPrepEvent(
    ctx.repo,
    ctx.userId,
    'jd_analyze_step_fail',
    { step: 'breakdown', fail_reason: step1FailReason(e) },
    secrets,
  );
  await trackPrepEvent(
    ctx.repo,
    ctx.userId,
    'jd_analyze_fail',
    { job_card_id: row.id, duration_ms, skill_count: 0, fail_reason: 'step1' },
    secrets,
  );
}

async function flagsFor(ctx: Ctx): Promise<AcceptFlags> {
  const live = readFlags ? await readFlags(ctx) : await readPrepFlags(ctx);
  const flags: AcceptFlags = {
    feature_p1_1b_enabled: live.feature_p1_1b_enabled === true,
    feature_p1_1d_enabled: live.feature_p1_1d_enabled === true,
  };
  if ('feature_questions_enabled' in live) {
    flags.feature_questions_enabled = live.feature_questions_enabled === true;
  }
  return flags;
}

/**
 * 受理时写入 0002 已有的 config_snapshot。本轮步骤 1–3 只读这份对象。
 * 不新增列。注入的读函数可以不带押题开关，这时沿用卡上已有值。
 */
function acceptSnapshot(
  prev: Record<string, unknown> | null,
  live: AcceptFlags,
  jobprepDaily: number,
): Record<string, unknown> {
  const questions =
    live.feature_questions_enabled !== undefined
      ? live.feature_questions_enabled === true
      : prev?.feature_questions_enabled === true;
  return {
    ...(prev ?? {}),
    feature_p1_1b_enabled: live.feature_p1_1b_enabled === true,
    feature_p1_1d_enabled: live.feature_p1_1d_enabled === true,
    feature_questions_enabled: questions,
    jobprep_daily: jobprepDaily,
  };
}

/**
 * 整卡生成、单步重试、匹配和押题合并这一个窗口（openapi）。
 * 每用户每分钟 2 次。第 3 次 429，details.scope=jobprep，不计次、不预留。
 */
export const JOBPREP_RATE = { limit: 2, windowSec: 60 } as const;

export function jobprepRateKey(userId: string): string {
  return `jobprep:user:${userId}`;
}

export async function assertJobprepRate(userId: string): Promise<void> {
  const hit = await rateLimit({ key: jobprepRateKey(userId), ...JOBPREP_RATE });
  if (hit.ok) return;
  throw new HttpError(
    'RATE_LIMITED',
    '操作太频繁，请 1 分钟后再试',
    { scope: 'jobprep' },
    { 'Retry-After': String(Math.max(1, hit.retryAfterSec)) },
  );
}

/**
 * 卡不存在时，日配额用尽仍返回与 holdQuota 相同的 429（key / limit / remaining / reset_at）。
 * 只读用量，不预留、不写快照、不调模型。有余量则由调用方继续 404。
 */
async function assertJobprepQuota(ctx: Ctx): Promise<void> {
  const date = shanghaiDate(ctx.clock.now());
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const limit = limits.jobprep_daily ?? 0;
  const rows = await ctx.repo.getQuotaUsage(ctx.userId, date);
  const row = rows.find((item) => item.key === 'jobprep_daily');
  const used = row?.used ?? 0;
  const reserved = row?.reserved ?? 0;
  if (used + reserved < limit) return;
  throw new HttpError('QUOTA_EXCEEDED', '今天的次数用完了，明天 0 点（北京时间）恢复', {
    key: 'jobprep_daily',
    limit,
    remaining: 0,
    reset_at: shanghaiDayEnd(date),
  });
}

/** POST /job-cards/{id}/breakdown 的步骤 1。模型失败也返回岗位卡（202），不走 502/504。 */
export async function generateBreakdown(
  ctx: Ctx,
  jobCardId: string,
  opts?: {
    deadlineAt?: number;
    repo?: JobCardRepo;
    skipGates?: boolean;
    skipHold?: boolean;
    /** 步骤已写成 running 后调用，供路由先返回这张卡。 */
    onAccepted?: (card: JobCard) => void;
  },
): Promise<JobCard> {
  // 熔断先于频控和预留。打开时 503，不写快照、不调模型、不占 jobprep_daily。
  // 流水线已经查过熔断和频控时 skipGates，避免每分钟名额算两次。
  if (!opts?.skipGates) await assertCircuitClosed();
  const repo = breakdownCards(opts?.repo);
  const row = await repo.get(ctx.userId, jobCardId);
  if (!row) {
    await assertJobprepQuota(ctx);
    throw notFound();
  }
  // 频控在预留之前。超限直接返回，不写快照、不调模型、不占 jobprep_daily。
  if (!opts?.skipGates) await assertJobprepRate(ctx.userId);
  const live = await flagsFor(ctx);
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const snapshot = acceptSnapshot(row.config_snapshot, live, limits.jobprep_daily ?? 0);
  const acceptedAt = ctx.clock.now();
  // 免费重新生成已经在受理时消耗资格，这里不再预留、不占 jobprep_daily。
  const hold = opts?.skipHold ? null : await holdQuota(ctx, 'jobprep_daily');
  const running: StepStatus = { ...row.step_status, breakdown: 'running' };
  const startedMs = acceptedAt.getTime();
  try {
    const acceptedRow = await repo.applyBreakdown(ctx.userId, jobCardId, {
      step_status: running,
      config_snapshot: snapshot,
      last_error: null,
    });
    if (!acceptedRow) throw notFound();
    opts?.onAccepted?.(toJobCard(acceptedRow));
    // 步骤 1 的请求只读刚落库的快照，不读受理之后的实时开关。
    const flags = prepFeaturesFromSnapshot(acceptedRow.config_snapshot);
    // 手机、邮箱、身份证按 redact.ts 换成占位符后再进 prompt。库里的 jd_text 仍是原文。
    const maskTally = { count: 0 };
    const built = buildBreakdownRequest(maskPiiPlaceholders(row.jd_text ?? '', maskTally), flags);
    const result = await ctx.llm.chat({
      scene: built.scene,
      step: built.step,
      reasoning: built.reasoning,
      expect_json: true,
      messages: built.messages,
      json_schema: built.json_schema,
      user_id: ctx.userId,
      job_card_id: jobCardId,
      counted: false,
      redacted_count: maskTally.count,
      deadlineAt: opts?.deadlineAt,
    });
    const accepted = assertBreakdownCore(acceptBreakdown(result.content, flags));
    const saved = await repo.applyBreakdown(ctx.userId, jobCardId, {
      step_status: { ...row.step_status, breakdown: 'ok' },
      breakdown_json: accepted as unknown as Record<string, unknown>,
      last_error: null,
    });
    if (!saved) throw notFound();
    if (hold) {
      holds.set(jobCardId, hold);
      openPrepReservation({ jobCardId, userId: ctx.userId, acceptedAt });
      await publishPrepLease(jobCardId);
    }
    return toJobCard(saved);
  } catch (e) {
    if (hold) await hold.release();
    const stopped = e instanceof LLMError && e.message === 'user stop';
    const saved = await repo.applyBreakdown(ctx.userId, jobCardId, {
      step_status: { ...row.step_status, breakdown: 'failed' },
      breakdown_json: null,
      last_error: stopped ? 'common.stopped' : 'prep.failed',
    });
    await trackStep1Failure(ctx, row, startedMs, e);
    if (e instanceof LLMError && e.code === 'AI_CIRCUIT_OPEN') throw toLlmHttpError(e);
    if (!saved) throw notFound();
    return toJobCard(saved);
  }
}
