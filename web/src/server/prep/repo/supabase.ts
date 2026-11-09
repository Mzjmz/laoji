import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import type { MemoryJobCardRepo } from './memory';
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

/** 0002 列清单，顺序与 JOB_CARD_COLUMNS 一致。select 用这份字面量，不写 *。 */
export const JOB_CARD_COLS =
  'id,user_id,title,company,jd_text,jd_file_id,resume_file_id,self_intro,resume_snapshot,j14_free_regen_used,config_snapshot,step_status,analyze_status,questions_status,match_score,match_basis,confidence,breakdown_json,match_json,plan_json,questions_json,generic_questions,progress,stale,last_error,created_at,updated_at,deleted_at,redact_status,redact_fail_reason,j14_free_pending';

type DbError = { code?: string; message?: string } | null;
type R<T> = { data: T | null; error: DbError };

/** 错误只带 code，不带原文（开发规范 §8）。 */
function check<T>(r: R<T>): T | null {
  if (r.error) throw new Error(`db error ${r.error.code ?? 'unknown'}`);
  return r.data;
}
function must<T>(r: R<T>): T {
  const data = check(r);
  if (data === null) throw new Error('db error no_data');
  return data;
}

/** 码点个数，对齐 PostgreSQL char_length。 */
function chars(value: string): number {
  return [...value].length;
}

function checkLen(field: JobCardTextField, value: string, min: number, max: number): void {
  const n = chars(value);
  if (n < min) throw new JobCardConstraintError(field, 'too_short');
  if (n > max) throw new JobCardConstraintError(field, 'too_long');
}

function snapshotOf(input: JobCardInsert): Record<string, unknown> | null {
  const snapshot = input.config_snapshot ?? null;
  if (snapshot !== null && (typeof snapshot !== 'object' || Array.isArray(snapshot))) {
    throw new JobCardConstraintError('config_snapshot', 'invalid');
  }
  return snapshot ? structuredClone(snapshot) : null;
}

function assertInsert(input: JobCardInsert): void {
  checkLen('title', input.title, 1, 50);
  checkLen('jd_text', input.jd_text, 50, 20_000);
  if (input.company != null) checkLen('company', input.company, 0, 50);
  if (input.self_intro != null) checkLen('self_intro', input.self_intro, 0, 500);
}

function cloneJson<T>(value: T | null | undefined): T | null {
  return value ? structuredClone(value) : null;
}

/** checklist 不是列。并进 plan_json，保留 strategy。对齐内存仓库。 */
function planWithChecklist(
  prev: JobCardRow['plan_json'],
  checklist: unknown[] | undefined,
): Record<string, unknown> {
  const base =
    prev && typeof prev === 'object' && !Array.isArray(prev) ? structuredClone(prev) : {};
  return { ...base, checklist: structuredClone(checklist ?? []) };
}

export const UPLOAD_FILE_CARD_COLS =
  'id,user_id,purpose,parse_status,redact_status,redact_fail_reason,extracted_text,resume_text_redacted,resume_deleted_at,file_deleted_at';

export interface UploadFileCardSource {
  id: string;
  user_id: string;
  purpose: string;
  parse_status: 'pending' | 'done' | 'failed' | 'scanned_pdf';
  redact_status: 'pending' | 'ok' | 'failed' | null;
  redact_fail_reason: 'timeout' | 'strong_rule_hit' | 'model_error' | null;
  extracted_text: string | null;
  resume_text_redacted: string | null;
  resume_deleted_at: string | null;
  file_deleted_at: string | null;
}

/** 用户客户端与 service_role 都显式带 user_id，并排除已软删行。张数先计后插，不加迁移。 */
export class SupabaseJobCardRepo implements JobCardRepo {
  constructor(private readonly db: SupabaseClient) {}

  async create(input: JobCardInsert, cardsMax: number = JOB_CARDS_MAX): Promise<JobCardRow> {
    assertInsert(input);
    const snapshot = snapshotOf(input);
    const redact = cardRedact(input.redact_status, input.redact_fail_reason);
    const counted = await this.db
      .from('job_card')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', input.user_id)
      .is('deleted_at', null);
    if (counted.error) throw new Error(`db error ${counted.error.code ?? 'unknown'}`);
    if ((counted.count ?? 0) >= cardsMax) throw new JobCardLimitError(cardsMax);
    return must(
      await this.db
        .from('job_card')
        .insert({
          user_id: input.user_id,
          title: input.title,
          company: input.company ?? null,
          jd_text: input.jd_text,
          jd_file_id: input.jd_file_id ?? null,
          resume_file_id: input.resume_file_id ?? null,
          self_intro: input.self_intro ?? null,
          resume_snapshot: input.resume_snapshot ?? null,
          config_snapshot: snapshot,
          redact_status: redact.redact_status,
          redact_fail_reason: redact.redact_fail_reason,
        })
        .select(JOB_CARD_COLS)
        .single(),
    ) as JobCardRow;
  }

  async get(userId: string, id: string): Promise<JobCardRow | null> {
    return check(
      await this.db
        .from('job_card')
        .select(JOB_CARD_COLS)
        .eq('user_id', userId)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as JobCardRow | null;
  }

  async readUploadFile(userId: string, id: string): Promise<UploadFileCardSource | null> {
    return check(
      await this.db
        .from('upload_file')
        .select(UPLOAD_FILE_CARD_COLS)
        .eq('user_id', userId)
        .eq('id', id)
        .maybeSingle(),
    ) as UploadFileCardSource | null;
  }

  /** PATCH 写编辑列和卡级脱敏。updated_at 交给 0002 的 set_updated_at。不改 j14_free_regen_used。 */
  async writeEdit(
    userId: string,
    id: string,
    patch: Parameters<MemoryJobCardRepo['writeEdit']>[2],
  ): Promise<JobCardRow | null> {
    const current = await this.get(userId, id);
    if (!current) return null;
    const redact = cardRedact(patch.redact_status, patch.redact_fail_reason);
    const cols: Record<string, unknown> = Object.fromEntries(
      Object.entries({ ...patch, ...redact }).filter(([k]) => k !== 'updated_at'),
    );
    if (
      j14FreePendingAfterEdit(current, {
        redact_status: redact.redact_status,
        resume_snapshot: patch.resume_snapshot,
      })
    ) {
      cols.j14_free_pending = true;
    }
    return this.writeOwned(userId, id, current, cols);
  }

  /**
   * 一条条件 UPDATE。只有 pending 且 used=false 的未软删本卡返回行。
   * 同时标 generating，使输掉的请求读到进行中，不能再开一轮。
   * 语句失败则整句回滚，不留 pending/used 的中间态。客户端角色没有这两列的写权限。
   */
  async claimJ14FreeRegen(userId: string, id: string): Promise<boolean> {
    // 0022：authenticated 不能写消费两列。用户令牌 42501 时改用 service_role，条件不变。
    const q = (db: SupabaseClient) =>
      db
        .from('job_card')
        .update({
          j14_free_regen_used: true,
          j14_free_pending: false,
          analyze_status: 'generating',
        })
        .eq('id', id)
        .eq('user_id', userId)
        .is('deleted_at', null)
        .eq('j14_free_pending', true)
        .eq('j14_free_regen_used', false)
        .select('id')
        .maybeSingle();
    const first = await q(this.db);
    return check(first.error?.code === '42501' ? await q(getServiceClient()) : first) != null;
  }

  async list(userId: string): Promise<JobCardRow[]> {
    return (check(
      await this.db
        .from('job_card')
        .select(JOB_CARD_COLS)
        .eq('user_id', userId)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false }),
    ) ?? []) as JobCardRow[];
  }

  async updateStepStatus(
    userId: string,
    id: string,
    stepStatus: StepStatus,
  ): Promise<JobCardRow | null> {
    assertStepStatus(stepStatus);
    return check(
      await this.db
        .from('job_card')
        .update({
          step_status: { ...stepStatus },
          analyze_status: deriveAnalyzeStatus(stepStatus),
        })
        .eq('user_id', userId)
        .eq('id', id)
        .is('deleted_at', null)
        .select(JOB_CARD_COLS)
        .maybeSingle(),
    ) as JobCardRow | null;
  }

  /**
   * 先读可见行。跨用户、不存在、已软删返回 null，不发 update。
   * 空补丁写入当前 updated_at，0002 的 set_updated_at 再覆盖为 now()。
   */
  private async writeOwned(
    userId: string,
    id: string,
    current: JobCardRow,
    update: Record<string, unknown>,
  ): Promise<JobCardRow | null> {
    const payload = Object.keys(update).length > 0 ? update : { updated_at: current.updated_at };
    return check(
      await this.db
        .from('job_card')
        .update(payload)
        .eq('user_id', userId)
        .eq('id', id)
        .is('deleted_at', null)
        .select(JOB_CARD_COLS)
        .maybeSingle(),
    ) as JobCardRow | null;
  }

  async applyBreakdown(
    userId: string,
    id: string,
    patch: Parameters<JobCardRepo['applyBreakdown']>[2],
  ): Promise<JobCardRow | null> {
    const current = await this.get(userId, id);
    if (!current) return null;
    assertStepStatus(patch.step_status);
    const update: Record<string, unknown> = {
      step_status: { ...patch.step_status },
      analyze_status: deriveAnalyzeStatus(patch.step_status),
    };
    if ('breakdown_json' in patch) update.breakdown_json = cloneJson(patch.breakdown_json);
    if ('last_error' in patch) update.last_error = patch.last_error ?? null;
    if ('config_snapshot' in patch) update.config_snapshot = cloneJson(patch.config_snapshot);
    return this.writeOwned(userId, id, current, update);
  }

  async applyMatch(
    userId: string,
    id: string,
    patch: Parameters<JobCardRepo['applyMatch']>[2],
  ): Promise<JobCardRow | null> {
    const current = await this.get(userId, id);
    if (!current) return null;
    assertStepStatus(patch.step_status);
    const update: Record<string, unknown> = {
      step_status: { ...patch.step_status },
      analyze_status: deriveAnalyzeStatus(patch.step_status),
    };
    if ('match_json' in patch) update.match_json = cloneJson(patch.match_json);
    if ('match_score' in patch) update.match_score = patch.match_score ?? null;
    if ('match_basis' in patch) update.match_basis = patch.match_basis ?? null;
    if ('confidence' in patch) update.confidence = patch.confidence ?? null;
    if ('last_error' in patch) update.last_error = patch.last_error ?? null;
    return this.writeOwned(userId, id, current, update);
  }

  async applyPlan(
    userId: string,
    id: string,
    patch: Parameters<JobCardRepo['applyPlan']>[2],
  ): Promise<JobCardRow | null> {
    const current = await this.get(userId, id);
    if (!current) return null;
    const update: Record<string, unknown> = {};
    if (patch.step_status) {
      assertStepStatus(patch.step_status);
      update.step_status = { ...patch.step_status };
      update.analyze_status = deriveAnalyzeStatus(patch.step_status);
    }
    let plan: JobCardRow['plan_json'] | undefined;
    if ('plan_json' in patch) plan = cloneJson(patch.plan_json);
    if ('checklist' in patch) {
      plan = planWithChecklist(plan !== undefined ? plan : current.plan_json, patch.checklist);
    }
    if (plan !== undefined) update.plan_json = plan;
    if ('last_error' in patch) update.last_error = patch.last_error ?? null;
    if (patch.progress !== undefined) update.progress = patch.progress;
    return this.writeOwned(userId, id, current, update);
  }

  async applyQuestions(
    userId: string,
    id: string,
    patch: Parameters<JobCardRepo['applyQuestions']>[2],
  ): Promise<JobCardRow | null> {
    const current = await this.get(userId, id);
    if (!current) return null;
    const update: Record<string, unknown> = {};
    if (patch.questions_status) update.questions_status = patch.questions_status;
    if ('questions_json' in patch) update.questions_json = cloneJson(patch.questions_json);
    if (patch.generic_questions !== undefined) update.generic_questions = patch.generic_questions;
    if (patch.progress !== undefined) update.progress = patch.progress;
    if ('last_error' in patch) update.last_error = patch.last_error ?? null;
    if ('config_snapshot' in patch) update.config_snapshot = cloneJson(patch.config_snapshot);
    return this.writeOwned(userId, id, current, update);
  }

  /** 软删清空 JD 正文、副本和生成结果。title 仍保留。触发器释放 reserved 配额。 */
  async delete(userId: string, id: string): Promise<JobCardRow | null> {
    return check(
      await this.db
        .from('job_card')
        .update({
          deleted_at: new Date().toISOString(),
          jd_text: null,
          resume_snapshot: null,
          self_intro: null,
          breakdown_json: null,
          match_json: null,
          plan_json: null,
          questions_json: null,
          match_score: null,
          match_basis: null,
          confidence: null,
          last_error: null,
        })
        .eq('user_id', userId)
        .eq('id', id)
        .is('deleted_at', null)
        .select(JOB_CARD_COLS)
        .maybeSingle(),
    ) as JobCardRow | null;
  }
}
