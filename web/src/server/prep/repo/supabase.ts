import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  JOB_CARDS_MAX,
  JobCardConstraintError,
  JobCardLimitError,
  assertStepStatus,
  deriveAnalyzeStatus,
  type JobCardInsert,
  type JobCardRepo,
  type JobCardRow,
  type JobCardTextField,
  type StepStatus,
} from './types';

/** 0002 列清单，顺序与 JOB_CARD_COLUMNS 一致。select 用这份字面量，不写 *。 */
export const JOB_CARD_COLS =
  'id,user_id,title,company,jd_text,jd_file_id,resume_file_id,self_intro,resume_snapshot,j14_free_regen_used,config_snapshot,step_status,analyze_status,questions_status,match_score,match_basis,confidence,breakdown_json,match_json,plan_json,questions_json,generic_questions,progress,stale,last_error,created_at,updated_at,deleted_at';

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

/** 用户客户端与 service_role 都显式带 user_id，并排除已软删行。张数先计后插，不加迁移。 */
export class SupabaseJobCardRepo implements JobCardRepo {
  constructor(private readonly db: SupabaseClient) {}

  async create(input: JobCardInsert, cardsMax: number = JOB_CARDS_MAX): Promise<JobCardRow> {
    assertInsert(input);
    const snapshot = snapshotOf(input);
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
