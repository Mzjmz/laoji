import 'server-only';
import { codePointLength } from '@/lib/code-point-length';
import {
  JOB_CARDS_MAX,
  JobCardConstraintError,
  JobCardLimitError,
  assertStepStatus,
  cardRedact,
  deriveAnalyzeStatus,
  j14FreePendingAfterEdit,
  type JobCardInsert,
  type JobCardRepo,
  type JobCardRow,
  type JobCardTextField,
  type StepStatus,
} from './types';

const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };

/** 长度按码点，对齐 PostgreSQL char_length。 */
function checkLen(field: JobCardTextField, value: string, min: number, max: number): void {
  const n = codePointLength(value);
  if (n < min) throw new JobCardConstraintError(field, 'too_short');
  if (n > max) throw new JobCardConstraintError(field, 'too_long');
}

function clone<T>(row: T): T {
  return structuredClone(row);
}

/** 进程内 job_card。软删过滤、张数上限和列 check 与 0002 对齐。 */
export class MemoryJobCardRepo implements JobCardRepo {
  readonly rows = new Map<string, JobCardRow>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  private stamp(): string {
    return this.now().toISOString();
  }

  private visible(userId: string, id: string): JobCardRow | undefined {
    const row = this.rows.get(id);
    if (!row || row.user_id !== userId || row.deleted_at) return undefined;
    return row;
  }

  private activeCount(userId: string): number {
    let n = 0;
    for (const row of this.rows.values()) if (row.user_id === userId && !row.deleted_at) n += 1;
    return n;
  }

  async create(input: JobCardInsert, cardsMax: number = JOB_CARDS_MAX): Promise<JobCardRow> {
    checkLen('title', input.title, 1, 50);
    checkLen('jd_text', input.jd_text, 50, 20_000);
    if (input.company != null) checkLen('company', input.company, 0, 50);
    if (input.self_intro != null) checkLen('self_intro', input.self_intro, 0, 500);
    const snapshot = input.config_snapshot ?? null;
    if (snapshot !== null && (typeof snapshot !== 'object' || Array.isArray(snapshot))) {
      throw new JobCardConstraintError('config_snapshot', 'invalid');
    }
    if (this.activeCount(input.user_id) >= cardsMax) throw new JobCardLimitError(cardsMax);
    const redact = cardRedact(input.redact_status, input.redact_fail_reason);
    const at = this.stamp();
    const row: JobCardRow = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      title: input.title,
      company: input.company ?? null,
      jd_text: input.jd_text,
      jd_file_id: input.jd_file_id ?? null,
      resume_file_id: input.resume_file_id ?? null,
      self_intro: input.self_intro ?? null,
      resume_snapshot: input.resume_snapshot ?? null,
      j14_free_regen_used: false,
      config_snapshot: snapshot ? clone(snapshot) : null,
      step_status: { ...PENDING },
      analyze_status: 'none',
      questions_status: 'none',
      match_score: null,
      match_basis: null,
      confidence: null,
      breakdown_json: null,
      match_json: null,
      plan_json: null,
      questions_json: null,
      generic_questions: false,
      progress: 0,
      stale: false,
      last_error: null,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      redact_status: redact.redact_status,
      redact_fail_reason: redact.redact_fail_reason,
      j14_free_pending: false,
    };
    this.rows.set(row.id, row);
    return clone(row);
  }

  async get(userId: string, id: string): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    return row ? clone(row) : null;
  }

  /**
   * PATCH 写回。只改编辑碰到的列，匹配和步骤结果留在仓库那一行上。
   * 接口没有通用 update，签名不能改。get 返回的是拷贝，改拷贝不会进库。
   */
  writeEdit(
    userId: string,
    id: string,
    patch: {
      title: string;
      company: string | null;
      jd_text: string | null;
      jd_file_id: string | null;
      resume_file_id: string | null;
      resume_snapshot: string | null;
      self_intro: string | null;
      stale: boolean;
      updated_at: string;
      redact_status: JobCardRow['redact_status'];
      redact_fail_reason: JobCardRow['redact_fail_reason'];
    },
  ): JobCardRow | null {
    const row = this.visible(userId, id);
    if (!row) return null;
    const redact = cardRedact(patch.redact_status, patch.redact_fail_reason);
    const grantPending = j14FreePendingAfterEdit(row, {
      redact_status: redact.redact_status,
      resume_snapshot: patch.resume_snapshot,
    });
    row.title = patch.title;
    row.company = patch.company;
    row.jd_text = patch.jd_text;
    row.jd_file_id = patch.jd_file_id;
    row.resume_file_id = patch.resume_file_id;
    row.resume_snapshot = patch.resume_snapshot;
    row.self_intro = patch.self_intro;
    row.stale = patch.stale;
    row.updated_at = patch.updated_at;
    row.redact_status = redact.redact_status;
    row.redact_fail_reason = redact.redact_fail_reason;
    // j14_free_regen_used 不在这次编辑里。只有 J14 后成功换上 ok 快照才把 pending 置 true。
    if (grantPending) row.j14_free_pending = true;
    return row;
  }

  async list(userId: string): Promise<JobCardRow[]> {
    return [...this.rows.values()]
      .filter((row) => row.user_id === userId && !row.deleted_at)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
      .map((row) => clone(row));
  }

  async updateStepStatus(
    userId: string,
    id: string,
    stepStatus: StepStatus,
  ): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    assertStepStatus(stepStatus);
    row.step_status = { ...stepStatus };
    row.analyze_status = deriveAnalyzeStatus(row.step_status);
    row.updated_at = this.stamp();
    return clone(row);
  }

  /**
   * 步骤 1 落库。只改本步状态、拆解 JSON、受理快照和 last_error。
   * analyze_status 仍由 deriveAnalyzeStatus 回写，满足 job_card_status_chk。
   */
  async applyBreakdown(
    userId: string,
    id: string,
    patch: {
      step_status: StepStatus;
      breakdown_json?: Record<string, unknown> | null;
      last_error?: string | null;
      config_snapshot?: Record<string, unknown> | null;
    },
  ): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    assertStepStatus(patch.step_status);
    row.step_status = { ...patch.step_status };
    row.analyze_status = deriveAnalyzeStatus(row.step_status);
    if ('breakdown_json' in patch) {
      row.breakdown_json = patch.breakdown_json ? clone(patch.breakdown_json) : null;
    }
    if ('last_error' in patch) row.last_error = patch.last_error ?? null;
    if ('config_snapshot' in patch) {
      row.config_snapshot = patch.config_snapshot ? clone(patch.config_snapshot) : null;
    }
    row.updated_at = this.stamp();
    return clone(row);
  }

  /** 步骤 2 落库。分数、依据、置信与 match_json 一起写，满足 0002 的 check。 */
  async applyMatch(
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
  ): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    assertStepStatus(patch.step_status);
    row.step_status = { ...patch.step_status };
    row.analyze_status = deriveAnalyzeStatus(row.step_status);
    if ('match_json' in patch) row.match_json = patch.match_json ? clone(patch.match_json) : null;
    if ('match_score' in patch) row.match_score = patch.match_score ?? null;
    if ('match_basis' in patch) row.match_basis = patch.match_basis ?? null;
    if ('confidence' in patch) row.confidence = patch.confidence ?? null;
    if ('last_error' in patch) row.last_error = patch.last_error ?? null;
    row.updated_at = this.stamp();
    return clone(row);
  }

  /**
   * 步骤 3 落库。传 plan_json 整份替换；传 checklist 只改清单，保留 strategy。
   * 不改 step_status 时 analyze_status 也不动（勾选不计次、不改步骤）。
   */
  async applyPlan(
    userId: string,
    id: string,
    patch: {
      step_status?: StepStatus;
      plan_json?: Record<string, unknown> | null;
      checklist?: unknown[];
      last_error?: string | null;
      progress?: 0 | 50 | 100;
    },
  ): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    if (patch.step_status) {
      assertStepStatus(patch.step_status);
      row.step_status = { ...patch.step_status };
      row.analyze_status = deriveAnalyzeStatus(row.step_status);
    }
    if ('plan_json' in patch) row.plan_json = patch.plan_json ? clone(patch.plan_json) : null;
    if ('checklist' in patch) {
      const prev =
        row.plan_json && typeof row.plan_json === 'object' && !Array.isArray(row.plan_json)
          ? row.plan_json
          : {};
      row.plan_json = { ...clone(prev), checklist: clone(patch.checklist ?? []) };
    }
    if ('last_error' in patch) row.last_error = patch.last_error ?? null;
    if (patch.progress !== undefined) row.progress = patch.progress;
    row.updated_at = this.stamp();
    return clone(row);
  }

  /** 押题落库。不传的列保持原值，便于失败时只把状态改回去。 */
  async applyQuestions(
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
  ): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    if (patch.questions_status) row.questions_status = patch.questions_status;
    if ('questions_json' in patch) {
      row.questions_json = patch.questions_json ? clone(patch.questions_json) : null;
    }
    if (patch.generic_questions !== undefined) row.generic_questions = patch.generic_questions;
    if (patch.progress !== undefined) row.progress = patch.progress;
    if ('last_error' in patch) row.last_error = patch.last_error ?? null;
    if ('config_snapshot' in patch) {
      row.config_snapshot = patch.config_snapshot ? clone(patch.config_snapshot) : null;
    }
    row.updated_at = this.stamp();
    return clone(row);
  }

  async delete(userId: string, id: string): Promise<JobCardRow | null> {
    const row = this.visible(userId, id);
    if (!row) return null;
    const at = this.stamp();
    row.deleted_at = at;
    row.updated_at = at;
    // 简历副本随卡删除（0003）。软删同时清空 jd_text（AC-09-39）。title 仍保留。
    row.jd_text = null;
    row.resume_snapshot = null;
    row.self_intro = null;
    row.breakdown_json = null;
    row.match_json = null;
    row.plan_json = null;
    row.questions_json = null;
    row.match_score = null;
    row.match_basis = null;
    row.confidence = null;
    row.last_error = null;
    return clone(row);
  }

  /**
   * 与条件 UPDATE 同一把检查并置位：可见、pending、尚未 used 才翻转。
   * 同步完成，中间没有 await。同时标 generating，输掉的请求读到进行中。
   */
  async claimJ14FreeRegen(userId: string, id: string): Promise<boolean> {
    const row = this.visible(userId, id);
    if (!row || !row.j14_free_pending || row.j14_free_regen_used) return false;
    row.j14_free_regen_used = true;
    row.j14_free_pending = false;
    row.analyze_status = 'generating';
    row.updated_at = this.stamp();
    return true;
  }
}
