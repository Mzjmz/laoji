/**
 * 面试准备 mock 的内存状态。
 * 卡片、简历文件、配额和时钟都在这里，handler 与场景注入共用。
 */
import { API_MOCKING } from '@/lib/env';
import { shouldLogWarn80, stickyWarn80 } from '@/lib/quota-warn';
import { jdLengthIssue, prepProgress, SELF_MAX } from '@/lib/prep/progress';
import type { PrepCard, PrepNotice, PrepReservation } from '@/lib/prep/types';
import { newJobCard } from '../fixtures';
import { err } from '../utils';

export const ORDER = ['breakdown', 'match', 'plan'] as const;
export type StepKey = (typeof ORDER)[number];
export type FailStep = StepKey | null;

export const JD_DEFAULT =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
export const RESUME_TEXT = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';

export const JOB_CARDS_MAX_DEFAULT = 50;
export const RESUME_FILES_MAX_DEFAULT = 20;

export interface PrepServerEvent {
  name: string;
  props: Record<string, string | number | boolean | null>;
}

export interface FileRec {
  id: string;
  purpose: 'entry' | 'reading' | 'resume' | 'jd';
  filename: string;
  mime: string;
  size: number;
  parse_status: 'pending' | 'done' | 'failed' | 'scanned_pdf';
  redact_status: 'pending' | 'ok' | 'failed' | null;
  parse_fail_reason: 'timeout' | 'unsupported' | 'scanned' | 'corrupt' | null;
  redact_fail_reason: 'timeout' | 'strong_rule_hit' | 'model_error' | null;
  file_deleted_at: string | null;
  resume_deleted_at: string | null;
  resume_text_redacted: string | null;
  extracted_text: string | null;
  /**
   * resume_then_ok：到这个时间之前，读岗位卡仍是解析中。
   * 到点后的下一次读取变成脱敏成功。其它文件没有这个字段。
   */
  settleAt?: number;
}

export interface Rec {
  card: PrepCard;
  failStep: FailStep;
  lowConf: boolean;
  reservation: PrepReservation | null;
  history: PrepReservation[];
  retryCount: number;
  snapshot: string | null;
  hadRedact: boolean;
  config: { p1b: boolean; p1d: boolean; questions: boolean };
}

export const st = {
  clock: () => Date.now(),
  scenario: '',
  stickyFail: null as FailStep,
  forceLowConf: false,
  kbHit: false,
  /** 仅测试注入。有简历的成功匹配额外引用这一条本人条目；默认不引用。 */
  citeEntry: null as { id: string; quote: string } | null,
  uploadEnabled: true,
  questions: false,
  p1b: false,
  p1d: false,
  cardsMax: JOB_CARDS_MAX_DEFAULT,
  resumeFilesMax: RESUME_FILES_MAX_DEFAULT,
  limit: 10,
  used: 0,
  reserved: 0,
  /** 已写过 quota_warn_log 的上海日。释放不删。 */
  warnDays: [] as string[],
  userRetries: 0,
  cardRetryMax: 3,
  userRetryMax: 10,
  hits: [] as number[],
  pendingNotice: null as PrepNotice | null,
  events: [] as PrepServerEvent[],
  /** 重试次数按北京时间自然日。空串表示还没观察过，第一次不把已注入的次数清掉。 */
  retryDay: '',
};

export const cards = new Map<string, Rec>();
export const files = new Map<string, FileRec>();

export function iso(ms = st.clock()) {
  return new Date(ms).toISOString();
}

export function shanghaiDate(ms: number) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** 受理日北京时间 24:00 的 UTC 毫秒。 */
export function endOfShanghaiDay(ms: number) {
  const [y, m, d] = shanghaiDate(ms).split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!, 16, 0, 0);
}

export function failOf(s: string): FailStep {
  if (s === 'step1_fail') return 'breakdown';
  if (s === 'step2_fail') return 'match';
  if (s === 'step3_fail') return 'plan';
  return null;
}

export function scenarioOf(req: Request) {
  return (
    req.headers.get('x-mock-scenario') || new URL(req.url).searchParams.get('mock') || st.scenario
  );
}

/**
 * 浏览器 e2e 没有 mockPrep.setQuestionsEnabled。
 * 请求头 x-mock-feature 含 questions 时，本 worker 内打开押题开关。
 * 没有这个头时行为与原来一样。
 */
export function noteBrowserFeatures(req: Request) {
  if (browserFeature(req, 'questions')) st.questions = true;
  // e2e 没有 mockPrep.setUploadEnabled。没有这个头时上传开关仍是默认 true。
  if (browserFeature(req, 'resume-upload-off')) st.uploadEnabled = false;
}

export function browserFeature(req: Request, name: string) {
  const raw = req.headers.get('x-mock-feature') ?? '';
  return raw.split(',').some((part) => part.trim() === name);
}

export function pushEvent(name: string, props: PrepServerEvent['props']) {
  st.events.push({ name, props });
}

export function publish(rec: Rec): PrepCard {
  rec.card.progress = prepProgress(rec.card, rec.config.questions);
  persistPrep();
  return structuredClone(rec.card);
}

export function quotaDetails() {
  return {
    key: 'jobprep_daily',
    kind: 'jobprep_daily',
    limit: st.limit,
    remaining: Math.max(0, st.limit - st.used - st.reserved),
    reset_at: '2026-10-23T16:00:00Z',
  };
}

export function takeRate() {
  const now = st.clock();
  const recent = st.hits.filter((t) => now - t < 60_000);
  recent.push(now);
  st.hits = recent;
  return recent.length <= 2;
}

export function release(rec: Rec, reason: string) {
  const r = rec.reservation;
  if (!r || r.status !== 'reserved') return;
  r.status = 'released';
  r.releaseReason = reason;
  st.reserved = Math.max(0, st.reserved - 1);
  rec.history.push(r);
  rec.reservation = null;
}

/** 成功结算才记 warn80。同一上海日只一行。释放不写、也不删。 */
export function noteJobprepSettle() {
  st.used += 1;
  const day = shanghaiDate(st.clock());
  if (shouldLogWarn80(st.used, st.limit, st.warnDays.includes(day))) st.warnDays.push(day);
}

/** GET /quota 的 jobprep warn80。只看已结算 used 或当天日志，预留不计入。 */
export function jobprepWarn80(now = st.clock()) {
  return stickyWarn80(st.used, st.limit, st.warnDays.includes(shanghaiDate(now)));
}

export function openReservation(rec: Rec) {
  const now = st.clock();
  rec.reservation = {
    status: 'reserved',
    phase: 'running',
    taskId: crypto.randomUUID(),
    leaseToken: crypto.randomUUID(),
    acceptedAt: now,
    expiresAt: now + 15 * 60 * 1000,
    charged: true,
  };
  st.reserved += 1;
}

export function blankRec(over: Partial<PrepCard> = {}): Rec {
  const card = newJobCard({
    id: crypto.randomUUID(),
    jd_text: JD_DEFAULT,
    updated_at: iso(),
    created_at: iso(),
    ...over,
  }) as PrepCard;
  return {
    card,
    failStep: null,
    lowConf: false,
    reservation: null,
    history: [],
    retryCount: 0,
    snapshot: null,
    hadRedact: false,
    config: { p1b: st.p1b, p1d: st.p1d, questions: st.questions },
  };
}

/** GET /job-cards 的 JobCardSummary。jd_text 只在单卡详情里返回。 */
export function summary(c: PrepCard) {
  return {
    id: c.id,
    phase: c.phase,
    title: c.title,
    company: c.company,
    has_resume: c.has_resume,
    analyze_status: c.analyze_status,
    step_status: c.step_status,
    questions_status: c.questions_status,
    match_score: c.match_score,
    match_basis: c.match_basis,
    confidence: c.confidence,
    progress: c.progress,
    updated_at: c.updated_at,
  };
}

export function activeResumes() {
  return [...files.values()].filter(
    (f) => f.purpose === 'resume' && !f.resume_deleted_at && !f.file_deleted_at,
  );
}

export async function readJson(req: Request) {
  const text = await req.text();
  if (!text) return {} as Record<string, unknown>;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function validate(b: Record<string, unknown>, creating: boolean) {
  if (b.title != null) {
    const title = String(b.title);
    if (title.length < 1 || title.length > 50)
      return err(400, 'VALIDATION_ERROR', { field: 'title' });
  }
  if (b.company != null && String(b.company).length > 50)
    return err(400, 'VALIDATION_ERROR', { field: 'company' });
  if (b.jd_text != null) {
    const issue = jdLengthIssue(String(b.jd_text));
    if (issue) return err(400, 'VALIDATION_ERROR', { field: 'jd_text' });
  } else if (creating && b.jd_file_id == null) {
    /* 缺省 JD：兼容 FE-1 测试的空 body */
  }
  if (b.self_intro != null && String(b.self_intro).length > SELF_MAX)
    return err(400, 'VALIDATION_ERROR', { field: 'self_intro' });
  return null;
}

export function lenBucket(n: number) {
  if (n < 200) return 'lt200';
  if (n < 1000) return '200-999';
  return '1000+';
}

export function fileView(f: FileRec) {
  return {
    id: f.id,
    purpose: f.purpose,
    filename: f.filename,
    mime: f.mime,
    size: f.size,
    parse_status: f.parse_status,
    extracted_text_len: f.extracted_text?.length ?? 0,
    redact_status: f.redact_status,
    parse_fail_reason: f.parse_fail_reason,
    redact_fail_reason: f.redact_fail_reason,
    file_deleted_at: f.file_deleted_at,
    redacted_count: f.redact_status === 'ok' ? 1 : 0,
  };
}

export function makeFile(
  purpose: FileRec['purpose'],
  filename: string,
  size: number,
  kind: 'ok' | 'pending' | 'parse_failed',
): FileRec {
  return {
    id: crypto.randomUUID(),
    purpose,
    filename,
    mime: 'text/plain',
    size,
    parse_status: kind === 'parse_failed' ? 'failed' : kind === 'pending' ? 'pending' : 'done',
    redact_status:
      purpose !== 'resume' ? null : kind === 'ok' ? 'ok' : kind === 'pending' ? 'pending' : null,
    parse_fail_reason: kind === 'parse_failed' ? 'corrupt' : null,
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    resume_text_redacted: null,
    extracted_text: null,
  };
}

/** 浏览器 e2e 先看到解析中，再在下一次读取里变成成功。单测不走这条。 */
export const RESUME_SETTLE_MS = 3500;

export function armResumeSettle(f: FileRec) {
  f.settleAt = st.clock() + RESUME_SETTLE_MS;
}

/** 把还在 settleAt 里的简历反映到岗位卡上。到点则写成有简历、脱敏完成。 */
export function syncSettlingResume(rec: Rec) {
  const id = rec.card.resume_file_id;
  if (!id) return;
  const f = files.get(id);
  if (!f || f.settleAt == null) return;
  if (st.clock() < f.settleAt) {
    rec.card.resume_file_id = f.id;
    rec.card.has_resume = false;
    rec.card.notice = 'pending';
    rec.card.redact_status = 'pending';
    return;
  }
  delete f.settleAt;
  f.parse_status = 'done';
  f.redact_status = 'ok';
  f.parse_fail_reason = null;
  if (!f.extracted_text) f.extracted_text = RESUME_TEXT;
  f.resume_text_redacted = f.extracted_text;
  rec.card.resume_file_id = f.id;
  rec.card.has_resume = true;
  rec.card.notice = null;
  rec.card.redact_status = 'ok';
  rec.card.redact_fail_reason = null;
  rec.snapshot = f.resume_text_redacted;
}

/** 浏览器 e2e 整页刷新后仍能读到岗位卡和清单。单测不打开 API_MOCKING。 */
const PREP_STORE_KEY = 'laoji:mock:prep';

export function clearPrepStore() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(PREP_STORE_KEY);
  } catch {
    // 隐私模式：当次内存状态仍可用
  }
}

function persistPrep() {
  if (!API_MOCKING || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      PREP_STORE_KEY,
      JSON.stringify({
        cards: [...cards.values()],
        used: st.used,
        reserved: st.reserved,
        limit: st.limit,
        hits: st.hits,
      }),
    );
  } catch {
    // 隐私模式：当次内存状态仍可用
  }
}

function restorePrep() {
  if (!API_MOCKING || typeof localStorage === 'undefined') return;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(PREP_STORE_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  try {
    const data = JSON.parse(raw) as {
      cards?: Rec[];
      used?: number;
      reserved?: number;
      limit?: number;
      hits?: number[];
    };
    if (!Array.isArray(data.cards)) return;
    cards.clear();
    for (const rec of data.cards) {
      const id = rec?.card?.id;
      if (id) cards.set(id, rec);
    }
    if (typeof data.used === 'number') st.used = data.used;
    if (typeof data.reserved === 'number') st.reserved = data.reserved;
    if (typeof data.limit === 'number') st.limit = data.limit;
    if (Array.isArray(data.hits)) st.hits = data.hits.filter((n) => typeof n === 'number');
  } catch {
    // 坏数据当没有
  }
}

restorePrep();
