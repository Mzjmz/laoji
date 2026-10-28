import 'server-only';
import { readLimit } from '@/lib/prep/limits';
import { getDeps, requireUser, type Ctx } from '@/server/kb/context';
import { trackPrepEvent } from '@/server/kb/services/events';
import { HttpError, invalid, notFound } from '@/server/http/respond';
import { asObject, int, isUuid, str, uuid, type Obj } from '@/server/http/validate';
import { residual } from '@/server/resume/redact';
import { getPrepDeps } from './deps';
import { MemoryJobCardRepo } from './repo/memory';
import type { UploadFileCardSource } from './repo/supabase';
import type { JobCardRepo } from './repo/types';
import { JobCardConstraintError, JobCardLimitError, type JobCardRow } from './repo/types';
import { boundReservationRepo } from './reservation-supabase';
import { prepFeaturesFromSnapshot, projectJobCard } from './truth-strategy';

type RedactStatus = 'pending' | 'ok' | 'failed' | null;
type RedactFailReason = 'timeout' | 'strong_rule_hit' | 'model_error';
type ParseStatus = 'pending' | 'done' | 'failed' | 'scanned_pdf';

/** 建卡时读到的上传文件。测试注入；生产适配器以后接到 upload_file。 */
export interface PrepFile {
  id: string;
  userId: string;
  purpose: 'jd' | 'resume';
  parseStatus: ParseStatus;
  redactStatus: RedactStatus;
  redactFailReason: RedactFailReason | null;
  extractedText: string | null;
  snapshot: string | null;
  deleted: boolean;
}

interface Meta {
  redactStatus: RedactStatus;
  redactFailReason: RedactFailReason | null;
}
interface ResumePick {
  fileId: string | null;
  snapshot: string | null;
  redactStatus: RedactStatus;
  redactFailReason: RedactFailReason | null;
}
const EMPTY_RESUME: ResumePick = {
  fileId: null,
  snapshot: null,
  redactStatus: null,
  redactFailReason: null,
};

/** quota-hold 的 release。未结算退预留；已结算直接返回，不退当日次数。 */
export interface JobprepHold {
  release: () => Promise<void>;
}

/**
 * 岗位卡进程内存储。redact_status 不在 0002 列上，放 meta。
 * cross_border_consent* 已从 PRD v2.3 删除，openapi 无此字段，读请求时忽略，响应不回传。
 */
export class PrepCardDb {
  private tick = Date.parse('2026-10-28T00:00:00.000Z');
  private clock: (() => Date) | null = null;
  remote = false;
  readonly repo: MemoryJobCardRepo;
  files = new Map<string, PrepFile>();
  meta = new Map<string, Meta>();
  /** 本卡尚未结束的 jobprep hold。删卡只 release 这一笔。 */
  jobprepHolds = new Map<string, JobprepHold>();
  /** 传入仓库时步骤 3 与步骤 1、2 写同一份卡。 */
  constructor(repo?: MemoryJobCardRepo) {
    this.repo = repo ?? new MemoryJobCardRepo(() => this.now());
  }
  now(): Date {
    if (this.clock) return this.clock();
    this.tick += 1000;
    return new Date(this.tick);
  }
  bind(repo: JobCardRepo): PrepCardDb {
    const db = new PrepCardDb(repo as unknown as MemoryJobCardRepo);
    db.files = this.files;
    db.meta = this.meta;
    db.jobprepHolds = this.jobprepHolds;
    db.clock = () => this.now();
    db.remote = true;
    return db;
  }
}

let current: PrepCardDb | null = null;
export const setPrepCardDb = (db: PrepCardDb | null) => {
  current = db;
};
export const prepCardDb = () => (current ??= new PrepCardDb());

/** 已经装配的仓库。没人用过就不创建，避免上传路径顺手落下空库。 */
export function existingPrepCardRepo(): MemoryJobCardRepo | null {
  return current?.repo ?? null;
}

export interface CardGate {
  cardsMax: number;
  uploadEnabled: boolean;
}

export async function authed(req: Request): Promise<{ ctx: Ctx; db: PrepCardDb } & CardGate> {
  const ctx = await requireUser(req, getDeps(req));
  const cfg = await ctx.repo.getPublicConfig();
  const db = prepCardDb();
  return {
    ctx,
    db: process.env.PREP_REPO === 'supabase' ? db.bind(getPrepDeps(req).repo) : db,
    cardsMax: readLimit(cfg.job_cards_max, 50),
    uploadEnabled: cfg.resume_upload_enabled !== false,
  };
}

const bucket = (n: number) => (n < 200 ? 'lt200' : n < 1000 ? '200-999' : '1000+');

function phaseOf(row: JobCardRow): 'running' | 'awaiting_retry' | 'done' | 'failed' {
  const s = row.step_status;
  if (
    row.analyze_status === 'generating' ||
    s.breakdown === 'running' ||
    s.match === 'running' ||
    s.plan === 'running'
  )
    return 'running';
  if (row.analyze_status === 'failed') return 'failed';
  if (row.analyze_status === 'partial') return 'awaiting_retry';
  return 'done';
}

function metaOf(db: PrepCardDb, id: string): Meta {
  return db.meta.get(id) ?? { redactStatus: null, redactFailReason: null };
}

async function metaFor(db: PrepCardDb, row: JobCardRow): Promise<Meta> {
  if (!db.remote) return metaOf(db, row.id);
  const file = row.resume_file_id ? await loadFile(db, row.user_id, row.resume_file_id) : undefined;
  if (!file || file.purpose !== 'resume' || file.deleted)
    return { redactStatus: null, redactFailReason: null };
  return {
    redactStatus: file.redactStatus,
    redactFailReason: file.redactStatus === 'failed' ? file.redactFailReason : null,
  };
}

async function summary(row: JobCardRow, db: PrepCardDb) {
  const meta = await metaFor(db, row);
  return {
    id: row.id,
    phase: phaseOf(row),
    title: row.title,
    company: row.company,
    has_resume: meta.redactStatus === 'ok' && row.resume_snapshot != null,
    analyze_status: row.analyze_status,
    step_status: row.step_status,
    questions_status: row.questions_status,
    match_score: row.match_score,
    match_basis: row.match_basis,
    confidence: row.confidence,
    progress: row.progress,
    updated_at: row.updated_at,
  };
}

async function view(row: JobCardRow, db: PrepCardDb) {
  const meta = await metaFor(db, row);
  const failed = meta.redactStatus === 'failed';
  const shown = projectJobCard(
    { breakdown: row.breakdown_json, plan: row.plan_json },
    prepFeaturesFromSnapshot(row.config_snapshot),
  );
  return {
    ...(await summary(row, db)),
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    j14_free_regen_used: row.j14_free_regen_used,
    redact_status: meta.redactStatus,
    redact_fail_reason: failed ? meta.redactFailReason : null,
    self_intro: row.self_intro,
    stale: row.stale,
    last_error: row.last_error,
    breakdown: shown.breakdown ?? null,
    plan: shown.plan ?? null,
    match: row.match_json,
    generic_questions: row.generic_questions,
    questions: row.questions_json,
  };
}

async function own(db: PrepCardDb, userId: string, id: string): Promise<JobCardRow> {
  const row = await db.repo.get(userId, uuid(id, 'jobCardId'));
  if (!row) throw notFound();
  return row;
}

async function loadFile(db: PrepCardDb, userId: string, id: string): Promise<PrepFile | undefined> {
  if (!db.remote) return db.files.get(id);
  const repo = db.repo as MemoryJobCardRepo & {
    readUploadFile?: (userId: string, id: string) => Promise<UploadFileCardSource | null>;
  };
  const row = await repo.readUploadFile?.(userId, id);
  if (!row || (row.purpose !== 'jd' && row.purpose !== 'resume')) return undefined;
  return {
    id: row.id,
    userId: row.user_id,
    purpose: row.purpose,
    parseStatus: row.parse_status,
    redactStatus: row.redact_status,
    redactFailReason: row.redact_fail_reason,
    extractedText: row.extracted_text,
    snapshot: row.resume_text_redacted,
    deleted: row.resume_deleted_at != null || row.file_deleted_at != null,
  };
}

async function fileOf(
  db: PrepCardDb,
  userId: string,
  id: string,
  purpose: 'jd' | 'resume',
): Promise<PrepFile> {
  const f = await loadFile(db, userId, id);
  const field = purpose === 'jd' ? 'jd_file_id' : 'resume_file_id';
  if (!f || f.userId !== userId || f.purpose !== purpose || f.deleted)
    throw invalid(field, 'not_found');
  return f;
}

/** 已经传过的共享简历。开关关闭后仍可选来建卡；新上传走 POST /files。 */
async function sharedResume(db: PrepCardDb, userId: string, id: string): Promise<boolean> {
  const f = await loadFile(db, userId, id);
  return f != null && f.userId === userId && f.purpose === 'resume' && !f.deleted;
}

/** 有 jd_file_id 时用文件抽出的文本（前端会同时带上 jd_text）。两边都没有才是缺 JD。 */
async function resolveJd(
  db: PrepCardDb,
  userId: string,
  b: Obj,
  prev: { text: string; fileId: string | null } | null,
): Promise<{ text: string; fileId: string | null }> {
  if (b.jd_file_id != null) {
    const f = await fileOf(db, userId, uuid(b.jd_file_id, 'jd_file_id'), 'jd');
    if (f.parseStatus === 'scanned_pdf') throw new HttpError('SCANNED_PDF', '暂不支持扫描版 PDF');
    if (f.parseStatus !== 'done') throw invalid('jd_file_id', 'not_ready');
    return { text: str(f.extractedText ?? '', 'jd_text', { min: 50, max: 20_000 }), fileId: f.id };
  }
  if (b.jd_text != null)
    return { text: str(b.jd_text, 'jd_text', { min: 50, max: 20_000 }), fileId: null };
  if (prev) return prev;
  throw invalid('jd_text', 'required');
}

async function resolveResume(
  db: PrepCardDb,
  userId: string,
  b: Obj,
  prev: ResumePick,
  uploadEnabled: boolean,
): Promise<ResumePick> {
  if (b.resume_file_id === undefined) return prev;
  if (b.resume_file_id === null) return EMPTY_RESUME;
  const id = uuid(b.resume_file_id, 'resume_file_id');
  // 开关只拦新上传。库里已有的共享简历关闭后仍可建卡；本卡已挂的同一份也不拦。
  if (!uploadEnabled && id !== prev.fileId && !(await sharedResume(db, userId, id)))
    throw new HttpError('RESUME_UPLOAD_DISABLED', '简历上传暂时关闭了');
  const f = await fileOf(db, userId, id, 'resume');
  if (f.parseStatus === 'scanned_pdf') throw new HttpError('SCANNED_PDF', '暂不支持扫描版 PDF');
  if (f.redactStatus === 'pending' || f.parseStatus === 'pending')
    throw new HttpError('STATE_CONFLICT', '简历还在处理中', { reason: 'redacting' });
  const snapshot = f.snapshot && f.snapshot.length > 0 ? f.snapshot : null;
  const leaked = snapshot != null && residual(snapshot) > 0;
  if (f.redactStatus === 'failed' || leaked) {
    return {
      fileId: null,
      snapshot: null,
      redactStatus: 'failed',
      redactFailReason:
        f.redactStatus === 'failed' ? (f.redactFailReason ?? 'strong_rule_hit') : 'strong_rule_hit',
    };
  }
  if (f.redactStatus === 'ok' && snapshot)
    return { fileId: f.id, snapshot, redactStatus: 'ok', redactFailReason: null };
  return EMPTY_RESUME;
}

function textOrNull(v: unknown, field: string, max: number): string | null {
  return v == null ? null : str(v, field, { max });
}

function applyTexts(b: Obj) {
  return {
    title: b.title === undefined ? undefined : str(b.title, 'title', { min: 1, max: 50 }),
    company: b.company === undefined ? undefined : textOrNull(b.company, 'company', 50),
    selfIntro: b.self_intro === undefined ? undefined : textOrNull(b.self_intro, 'self_intro', 500),
  };
}

function raiseRepo(e: unknown): never {
  if (e instanceof JobCardLimitError)
    throw new HttpError('LIMIT_EXCEEDED', '岗位卡已满', { key: 'job_cards', limit: e.limit });
  if (e instanceof JobCardConstraintError) {
    const reason =
      e.reason === 'too_long'
        ? 'max_length'
        : e.reason === 'too_short'
          ? 'min_length_50'
          : 'invalid';
    throw invalid(e.field, reason);
  }
  throw e;
}

function encodeCursor(row: JobCardRow): string {
  return Buffer.from(JSON.stringify({ k: row.updated_at, i: row.id })).toString('base64url');
}
function decodeCursor(c: string): { k: string; i: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString()) as { k?: unknown; i?: unknown };
    if (typeof v.k === 'string' && isUuid(v.i)) return { k: v.k, i: v.i };
  } catch {
    /* invalid */
  }
  throw invalid('cursor', 'invalid');
}

/** GET /job-cards。按更新时间倒序，条目是 JobCardSummary。 */
export async function listJobCards(ctx: Ctx, db: PrepCardDb, params: URLSearchParams) {
  const limit =
    params.get('limit') == null ? 20 : int(params.get('limit'), 'limit', { min: 1, max: 50 });
  const rows = await db.repo.list(ctx.userId);
  let start = 0;
  const cursor = params.get('cursor');
  if (cursor) {
    const c = decodeCursor(cursor);
    const i = rows.findIndex((r) => r.id === c.i && r.updated_at === c.k);
    if (i < 0) throw invalid('cursor', 'invalid');
    start = i + 1;
  }
  const page = rows.slice(start, start + limit);
  return {
    items: await Promise.all(page.map((r) => summary(r, db))),
    next_cursor: rows.length > start + limit ? encodeCursor(page[page.length - 1]!) : null,
  };
}

/** POST /job-cards。不计次。脱敏失败仍 201，redact_status=failed。 */
export async function createJobCard(ctx: Ctx, db: PrepCardDb, body: unknown, gate: CardGate) {
  const b = asObject(body);
  const texts = applyTexts(b);
  const jd = await resolveJd(db, ctx.userId, b, null);
  const resume = await resolveResume(db, ctx.userId, b, EMPTY_RESUME, gate.uploadEnabled);
  let row: JobCardRow;
  try {
    row = await db.repo.create(
      {
        user_id: ctx.userId,
        title: texts.title ?? ([...jd.text].slice(0, 20).join('') || '岗位卡'),
        company: texts.company ?? null,
        jd_text: jd.text,
        jd_file_id: jd.fileId,
        resume_file_id: resume.fileId,
        self_intro: texts.selfIntro ?? null,
        resume_snapshot: resume.snapshot,
      },
      gate.cardsMax,
    );
  } catch (e) {
    raiseRepo(e);
  }
  if (!db.remote)
    db.meta.set(row.id, {
      redactStatus: resume.redactStatus,
      redactFailReason: resume.redactFailReason,
    });
  await trackPrepEvent(
    ctx.repo,
    ctx.userId,
    'jobcard_create',
    {
      job_card_id: row.id,
      source: jd.fileId ? 'file' : 'paste',
      has_resume: resume.redactStatus === 'ok',
      has_self_intro: (texts.selfIntro ?? '') !== '',
      jd_len_bucket: bucket([...jd.text].length),
    },
    [jd.text, resume.snapshot ?? '', texts.selfIntro ?? ''],
  );
  return view((await db.repo.get(ctx.userId, row.id)) ?? row, db);
}

/** GET /job-cards/{id}。轮询 step_status 与 phase。 */
export async function getJobCard(ctx: Ctx, db: PrepCardDb, id: string) {
  return view(await own(db, ctx.userId, id), db);
}

/** PATCH。改 JD、简历或自述后 stale=true。已有快照不因开关关闭而丢。重传只换快照，不预留、不跑匹配。 */
export async function updateJobCard(
  ctx: Ctx,
  db: PrepCardDb,
  id: string,
  body: unknown,
  gate: CardGate,
) {
  const row = await own(db, ctx.userId, id);
  const b = asObject(body);
  const texts = applyTexts(b);
  const jd = await resolveJd(db, ctx.userId, b, {
    text: row.jd_text ?? '',
    fileId: row.jd_file_id,
  });
  const prev = {
    ...EMPTY_RESUME,
    fileId: row.resume_file_id,
    snapshot: row.resume_snapshot,
    ...metaOf(db, row.id),
  };
  const resume = await resolveResume(db, ctx.userId, b, prev, gate.uploadEnabled);
  const selfIntro = texts.selfIntro === undefined ? row.self_intro : texts.selfIntro;
  const changed =
    jd.text !== row.jd_text ||
    jd.fileId !== row.jd_file_id ||
    resume.fileId !== row.resume_file_id ||
    resume.snapshot !== row.resume_snapshot ||
    selfIntro !== row.self_intro;
  const saved = await db.repo.writeEdit(ctx.userId, row.id, {
    title: texts.title !== undefined ? texts.title : row.title,
    company: texts.company !== undefined ? texts.company : row.company,
    jd_text: jd.text,
    jd_file_id: jd.fileId,
    resume_file_id: resume.fileId,
    resume_snapshot: resume.snapshot,
    self_intro: selfIntro,
    stale: changed ? true : row.stale,
    updated_at: db.now().toISOString(),
  });
  if (!saved) throw notFound();
  if (!db.remote)
    db.meta.set(saved.id, {
      redactStatus: resume.redactStatus,
      redactFailReason: resume.redactFailReason,
    });
  return view(saved, db);
}

/** 流水线把本卡的 holdQuota 句柄挂上。换一轮时覆盖上一笔。 */
export function attachJobprepHold(db: PrepCardDb, jobCardId: string, hold: JobprepHold): void {
  db.jobprepHolds.set(jobCardId, hold);
}

/**
 * DELETE /job-cards/{id}。软删。
 * 快照、自述、解析和 jd_text 由 repo 清掉。title 仍保留。
 * 未结算预留走该卡的 quota-hold.release；已结算的 release 不退次数。共享简历和其他卡不动。
 */
export async function deleteJobCard(ctx: Ctx, db: PrepCardDb, id: string): Promise<void> {
  const row = await own(db, ctx.userId, id);
  const deleted = await db.repo.delete(ctx.userId, row.id);
  if (!deleted) throw notFound();
  const hold = db.jobprepHolds.get(row.id);
  db.jobprepHolds.delete(row.id);
  db.meta.delete(row.id);
  if (hold) await hold.release();
  const repo = boundReservationRepo();
  if (!repo) return;
  const active = await repo.readReserved(ctx.userId, 'jobprep_daily', row.id);
  if (!active) return;
  const released = await repo.patchReserved(active.id, {
    status: 'released',
    release_reason: 'card_deleted',
  });
  if (released && !hold) await ctx.repo.releaseQuota(ctx.userId, 'jobprep_daily', active.quota_date);
}
