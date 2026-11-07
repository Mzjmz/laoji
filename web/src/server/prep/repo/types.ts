/**
 * job_card 端口。列对齐 0002，外加 0017 的 redact 列和 0021 的 j14_free_pending。
 * phase 不在表上。卡级脱敏只有 ok / failed / null，没有 pending。
 * j14_free_pending 只读进入 JobCard。客户端不能写入。
 */

export type CardRedactStatus = 'ok' | 'failed' | null;
export type CardRedactFailReason = 'timeout' | 'strong_rule_hit' | 'model_error' | null;

export const JOB_CARDS_MAX = 50;

/** 0002 列名，顺序与建表一致。 */
export const JOB_CARD_COLUMNS = [
  'id',
  'user_id',
  'title',
  'company',
  'jd_text',
  'jd_file_id',
  'resume_file_id',
  'self_intro',
  'resume_snapshot',
  'j14_free_regen_used',
  'config_snapshot',
  'step_status',
  'analyze_status',
  'questions_status',
  'match_score',
  'match_basis',
  'confidence',
  'breakdown_json',
  'match_json',
  'plan_json',
  'questions_json',
  'generic_questions',
  'progress',
  'stale',
  'last_error',
  'created_at',
  'updated_at',
  'deleted_at',
  'redact_status',
  'redact_fail_reason',
  'j14_free_pending',
] as const;

export type BreakdownStep = 'pending' | 'running' | 'ok' | 'failed';
export type LaterStep = BreakdownStep | 'skipped';

/** 步骤 1 没有 skipped（0002 step_status check）。 */
export interface StepStatus {
  breakdown: BreakdownStep;
  match: LaterStep;
  plan: LaterStep;
}

export type AnalyzeStatus = 'none' | 'generating' | 'partial' | 'ready' | 'failed';
export type QuestionsStatus = 'none' | 'generating' | 'ready' | 'failed';
export type MatchBasis = 'resume' | 'kb' | 'self' | 'none';
export type MatchConfidence = 'normal' | 'low';

export interface JobCardRow {
  id: string;
  user_id: string;
  title: string;
  company: string | null;
  jd_text: string | null;
  jd_file_id: string | null;
  resume_file_id: string | null;
  self_intro: string | null;
  resume_snapshot: string | null;
  j14_free_regen_used: boolean;
  config_snapshot: Record<string, unknown> | null;
  step_status: StepStatus;
  analyze_status: AnalyzeStatus;
  questions_status: QuestionsStatus;
  match_score: number | null;
  match_basis: MatchBasis | null;
  confidence: MatchConfidence | null;
  breakdown_json: Record<string, unknown> | null;
  match_json: Record<string, unknown> | null;
  plan_json: Record<string, unknown> | null;
  questions_json: unknown[] | null;
  generic_questions: boolean;
  progress: 0 | 50 | 100;
  stale: boolean;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** 0017。ok / failed / null。文件 pending 时建卡 409，不写 pending。 */
  redact_status: CardRedactStatus;
  redact_fail_reason: CardRedactFailReason;
  /**
   * 0021。曾经是 failed，其后换成带快照的 ok 简历，且免费重新生成还没用。
   * 不回填。响应只读返回，缺省 false。
   */
  j14_free_pending: boolean;
}

/** 建卡可写列。其余列用 0002 的 default。 */
export interface JobCardInsert {
  user_id: string;
  title: string;
  company?: string | null;
  jd_text: string;
  jd_file_id?: string | null;
  resume_file_id?: string | null;
  self_intro?: string | null;
  resume_snapshot?: string | null;
  config_snapshot?: Record<string, unknown> | null;
  redact_status?: CardRedactStatus;
  redact_fail_reason?: CardRedactFailReason;
}

export type JobCardTextField = 'title' | 'company' | 'jd_text' | 'self_intro';

/** 长度按 Unicode 码点，对齐 0002 char_length。 */
export class JobCardConstraintError extends Error {
  readonly name = 'JobCardConstraintError';
  constructor(
    readonly field:
      | JobCardTextField
      | 'step_status'
      | 'config_snapshot'
      | 'redact_status'
      | 'redact_fail_reason',
    readonly reason: 'too_short' | 'too_long' | 'invalid',
  ) {
    super(`${field}:${reason}`);
  }
}

/** 未软删张数达到上限。路由映射 409 LIMIT_EXCEEDED，details.key=job_cards。 */
export class JobCardLimitError extends Error {
  readonly name = 'JobCardLimitError';
  readonly key = 'job_cards' as const;
  constructor(readonly limit: number) {
    super('job_cards_max');
  }
}

const BREAKDOWN: readonly BreakdownStep[] = ['pending', 'running', 'ok', 'failed'];
const LATER: readonly LaterStep[] = ['pending', 'running', 'ok', 'failed', 'skipped'];

export function assertStepStatus(step: StepStatus): void {
  if (
    !step ||
    !BREAKDOWN.includes(step.breakdown) ||
    !LATER.includes(step.match) ||
    !LATER.includes(step.plan)
  ) {
    throw new JobCardConstraintError('step_status', 'invalid');
  }
}

/** 回写 analyze_status，使行满足 job_card_status_chk。running 优先于终态。 */
export function deriveAnalyzeStatus(step: StepStatus): AnalyzeStatus {
  if (step.breakdown === 'running' || step.match === 'running' || step.plan === 'running') {
    return 'generating';
  }
  if (step.breakdown === 'failed') return 'failed';
  if (step.breakdown === 'ok' && step.match === 'ok' && step.plan === 'ok') return 'ready';
  const stalled = (s: LaterStep) => s === 'failed' || s === 'skipped';
  if (step.breakdown === 'ok' && (stalled(step.match) || stalled(step.plan))) return 'partial';
  if (step.breakdown === 'ok') return 'generating';
  return 'none';
}

export interface JobCardRepo {
  /** cardsMax 缺省 JOB_CARDS_MAX。调用方传入当前配置，改配置不必发版。 */
  create(input: JobCardInsert, cardsMax?: number): Promise<JobCardRow>;
  /** 跨用户、不存在、已软删都返回 null。 */
  get(userId: string, id: string): Promise<JobCardRow | null>;
  /** 该用户未软删的卡，updated_at 降序。 */
  list(userId: string): Promise<JobCardRow[]>;
  updateStepStatus(userId: string, id: string, stepStatus: StepStatus): Promise<JobCardRow | null>;
  /**
   * 步骤 1 落库。只改本步状态、拆解 JSON、受理快照和 last_error。
   * analyze_status 仍由 deriveAnalyzeStatus 回写，满足 job_card_status_chk。
   */
  applyBreakdown(
    userId: string,
    id: string,
    patch: {
      step_status: StepStatus;
      breakdown_json?: Record<string, unknown> | null;
      last_error?: string | null;
      config_snapshot?: Record<string, unknown> | null;
    },
  ): Promise<JobCardRow | null>;
  /** 步骤 2 落库。分数、依据、置信与 match_json 一起写，满足 0002 的 check。 */
  applyMatch(
    userId: string,
    id: string,
    patch: {
      step_status: StepStatus;
      match_json?: JobCardRow['match_json'];
      match_score?: JobCardRow['match_score'];
      match_basis?: JobCardRow['match_basis'];
      confidence?: JobCardRow['confidence'];
      last_error?: JobCardRow['last_error'];
    },
  ): Promise<JobCardRow | null>;
  /**
   * 步骤 3 落库。传 plan_json 整份替换；传 checklist 只改清单，保留 strategy。
   * 不改 step_status 时 analyze_status 也不动（勾选不计次、不改步骤）。
   */
  applyPlan(
    userId: string,
    id: string,
    patch: {
      step_status?: StepStatus;
      plan_json?: Record<string, unknown> | null;
      checklist?: unknown[];
      last_error?: string | null;
      progress?: 0 | 50 | 100;
    },
  ): Promise<JobCardRow | null>;
  /** 押题落库。不传的列保持原值，便于失败时只把状态改回去。 */
  applyQuestions(
    userId: string,
    id: string,
    patch: {
      questions_status?: JobCardRow['questions_status'];
      questions_json?: JobCardRow['questions_json'];
      generic_questions?: boolean;
      progress?: JobCardRow['progress'];
      last_error?: string | null;
      config_snapshot?: Record<string, unknown> | null;
    },
  ): Promise<JobCardRow | null>;
  /** 软删。清空 JD 正文、简历副本、自述和生成结果。不持有配额，不退已结算次数。 */
  delete(userId: string, id: string): Promise<JobCardRow | null>;
  /**
   * 一条条件更新争抢 J14 免费重新生成。
   * pending 且 used=false、未软删、用户相符才把 used 置 true、pending 置 false，并标 generating。
   * 返回是否抢到。不得先读再无条件写。
   */
  claimJ14FreeRegen(userId: string, id: string): Promise<boolean>;
}

const REDACT_FAIL: readonly CardRedactFailReason[] = ['timeout', 'strong_rule_hit', 'model_error'];

/** 落库前收成 0017 的取值。pending 和其他非法值抛错，不写入。失败以外不留原因。 */
export function cardRedact(
  status: string | null | undefined,
  reason: string | null | undefined,
): { redact_status: CardRedactStatus; redact_fail_reason: CardRedactFailReason } {
  if (status != null && status !== 'ok' && status !== 'failed') {
    throw new JobCardConstraintError('redact_status', 'invalid');
  }
  if (reason != null && !REDACT_FAIL.includes(reason as CardRedactFailReason)) {
    throw new JobCardConstraintError('redact_fail_reason', 'invalid');
  }
  const redact_status: CardRedactStatus = status === 'ok' || status === 'failed' ? status : null;
  const redact_fail_reason: CardRedactFailReason =
    redact_status === 'failed' && REDACT_FAIL.includes(reason as CardRedactFailReason)
      ? (reason as CardRedactFailReason)
      : null;
  return { redact_status, redact_fail_reason };
}

/**
 * 换简历这一次写入是否应把 j14_free_pending 置 true。
 * 写入前是 failed，新简历是 ok 且快照非空，免费次数还没用。
 * 只表示「要置 true」。普通重传、失败重传、已用过的卡都不置。
 */
export function j14FreePendingAfterEdit(
  before: Pick<JobCardRow, 'redact_status' | 'j14_free_regen_used'>,
  after: { redact_status: CardRedactStatus; resume_snapshot: string | null },
): boolean {
  const snapshot = after.resume_snapshot;
  return (
    before.redact_status === 'failed' &&
    before.j14_free_regen_used === false &&
    after.redact_status === 'ok' &&
    snapshot != null &&
    snapshot.length > 0
  );
}
