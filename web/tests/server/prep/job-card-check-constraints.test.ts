/**
 * Q26-04：0002 job_card 的 check 用纯函数重写（不连数据库）。
 * create / applyBreakdown / applyMatch / applyPlan / applyQuestions 每次写入后都要满足这些 check，避免 23514。
 * 发现违反则把该用例锁成预期失败并在结果里写 DEFECT，不改产品代码。
 */
import { describe, expect, it } from 'vitest';
import { codePointLength } from '@/lib/code-point-length';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import {
  JobCardConstraintError,
  type JobCardInsert,
  type JobCardRow,
  type MatchBasis,
  type MatchConfidence,
  type StepStatus,
} from '@/server/prep/repo/types';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };
const OK: StepStatus = { breakdown: 'ok', match: 'ok', plan: 'ok' };
const BREAKDOWN = new Set(['pending', 'running', 'ok', 'failed']);
const LATER = new Set(['pending', 'running', 'ok', 'failed', 'skipped']);
const QUESTIONS = new Set(['none', 'generating', 'ready', 'failed']);

type StepName = StepStatus['breakdown'];
type LaterName = StepStatus['match'];

/** char_length CHECK 遇到 NULL 为未知，PostgreSQL 视为通过。NOT NULL 是 23502，不在这里。 */
function charLenOk(value: string | null, min: number, max: number): boolean {
  if (typeof value !== 'string') return value == null;
  const n = codePointLength(value);
  return n >= min && n <= max;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const S = (breakdown: StepName, match: LaterName, plan: LaterName): StepStatus => ({
  breakdown,
  match,
  plan,
});

/** job_card_status_chk。none / generating 不看步骤。 */
// prettier-ignore
export function jobCardStatusChk(row: JobCardRow): boolean {
  const step = row.step_status;
  const breakdown = step && typeof step === 'object' ? step.breakdown : undefined;
  const match = step && typeof step === 'object' ? step.match : undefined;
  const plan = step && typeof step === 'object' ? step.plan : undefined;
  const status = row.analyze_status;
  if (status === 'none' || status === 'generating') return true;
  if (status === 'ready') return breakdown === 'ok' && match === 'ok' && plan === 'ok';
  if (status === 'partial') {
    const stalled = match === 'failed' || match === 'skipped' || plan === 'failed' || plan === 'skipped';
    return breakdown === 'ok' && stalled;
  }
  return status === 'failed' && breakdown === 'failed';
}

/** job_card_score_basis_chk。resume 只要求置信非空；kb / self 必须是 low。 */
export function jobCardScoreBasisChk(row: JobCardRow): boolean {
  const { match_basis: basis, match_score: score, confidence } = row;
  if (basis == null && score == null && confidence == null) return true;
  if (basis === 'none' && score == null && confidence == null) return true;
  if (basis === 'resume' && score != null && confidence != null) return true;
  return (basis === 'kb' || basis === 'self') && score != null && confidence === 'low';
}

/** job_card_json_chk。plan 缺 checklist 时 coalesce 成 []；JSON null 不通过。 */
export function jobCardJsonChk(row: JobCardRow): boolean {
  if (row.match_json != null && !isObject(row.match_json)) return false;
  const plan = row.plan_json;
  if (plan != null) {
    if (!isObject(plan)) return false;
    if (Object.prototype.hasOwnProperty.call(plan, 'checklist')) {
      const checklist = plan.checklist;
      if (checklist !== undefined && !Array.isArray(checklist)) return false;
    }
  }
  return row.questions_json == null || Array.isArray(row.questions_json);
}

export function jobCardTitleLenChk(row: JobCardRow): boolean {
  return charLenOk(row.title, 1, 50);
}

export function jobCardJdTextLenChk(row: JobCardRow): boolean {
  return charLenOk(row.jd_text, 50, 20_000);
}

/** progress in (0, 50, 100)。 */
export function jobCardProgressChk(row: JobCardRow): boolean {
  return row.progress === 0 || row.progress === 50 || row.progress === 100;
}

function jobCardStepStatusChk(row: JobCardRow): boolean {
  const step = row.step_status as StepStatus | null;
  if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
  return BREAKDOWN.has(step.breakdown) && LATER.has(step.match) && LATER.has(step.plan);
}

/** 0002 job_card 上会变成 23514 的 check。空数组表示这一行可以落库。 */
// prettier-ignore
export function jobCardCheckViolations(row: JobCardRow): string[] {
  const score = row.match_score;
  const checks: [string, boolean][] = [
    ['job_card_status_chk', jobCardStatusChk(row)],
    ['job_card_score_basis_chk', jobCardScoreBasisChk(row)],
    ['job_card_json_chk', jobCardJsonChk(row)],
    ['title_len', jobCardTitleLenChk(row)],
    ['jd_text_len', jobCardJdTextLenChk(row)],
    ['progress', jobCardProgressChk(row)],
    ['step_status', jobCardStepStatusChk(row)],
    ['questions_status', QUESTIONS.has(row.questions_status)],
    ['match_score', score == null || (Number.isInteger(score) && score >= 0 && score <= 100)],
    ['confidence', row.confidence == null || row.confidence === 'normal' || row.confidence === 'low'],
    ['config_snapshot', row.config_snapshot == null || isObject(row.config_snapshot)],
    ['company_len', row.company == null || charLenOk(row.company, 0, 50)],
    ['self_intro_len', row.self_intro == null || charLenOk(row.self_intro, 0, 500)],
    ['job_card_redact_status_chk', row.redact_status == null || row.redact_status === 'ok' || row.redact_status === 'failed'],
    ['redact_fail_reason', row.redact_fail_reason == null || (row.redact_status === 'failed' && (row.redact_fail_reason === 'timeout' || row.redact_fail_reason === 'strong_rule_hit' || row.redact_fail_reason === 'model_error'))],
  ];
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

// prettier-ignore
function blank(): JobCardRow {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: USER, title: '数据开发', company: null,
    jd_text: '岗'.repeat(50), jd_file_id: null, resume_file_id: null, self_intro: null,
    resume_snapshot: null, j14_free_regen_used: false, config_snapshot: null,
    step_status: { ...PENDING }, analyze_status: 'none', questions_status: 'none',
    match_score: null, match_basis: null, confidence: null, breakdown_json: null, match_json: null,
    plan_json: null, questions_json: null, generic_questions: false, progress: 0, stale: false,
    last_error: null, created_at: '2026-10-28T00:00:00.000Z', updated_at: '2026-10-28T00:00:00.000Z',
    deleted_at: null, redact_status: null, redact_fail_reason: null,
    j14_free_pending: false,
  };
}

function row(over: Partial<JobCardRow>): JobCardRow {
  return { ...blank(), ...over };
}

function repo() {
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  return new MemoryJobCardRepo(() => new Date((t += 1000)));
}

function insert(over: Partial<JobCardInsert> = {}): JobCardInsert {
  return { user_id: USER, title: '数据开发', jd_text: '岗'.repeat(50), ...over };
}

/** 写入后的内存行和返回行都要过 check。 */
function holds(db: MemoryJobCardRepo, id: string, returned?: JobCardRow | null): JobCardRow {
  const stored = db.rows.get(id);
  expect(stored, id).toBeTruthy();
  expect(jobCardCheckViolations(stored as JobCardRow), id).toEqual([]);
  if (returned) expect(jobCardCheckViolations(returned), `${id} returned`).toEqual([]);
  return stored as JobCardRow;
}

async function created(over: Partial<JobCardInsert> = {}) {
  const db = repo();
  const card = await db.create(insert(over));
  holds(db, card.id, card);
  return { db, id: card.id };
}

function put(db: MemoryJobCardRepo, id: string, returned: Promise<JobCardRow | null>) {
  return returned.then((row) => holds(db, id, row));
}

// prettier-ignore
function matchOf(step: StepStatus, basis: MatchBasis, score: number | null, confidence: MatchConfidence | null) {
  return {
    step_status: step, match_json: { score, basis, confidence, skills: [] as unknown[] },
    match_score: score, match_basis: basis, confidence, last_error: null as string | null,
  };
}

const PLAN = {
  checklist: [{ id: 'c1', text: '看口径', done: false }],
  strategy: [{ title: '先看数' }],
};

// prettier-ignore
describe('job_card 0002 check 与内存仓库一致', () => {
  const bd = (db: MemoryJobCardRepo, id: string, step: StepStatus, extra: Record<string, unknown> = {}) =>
    put(db, id, db.applyBreakdown(USER, id, { step_status: step, ...extra }));
  const mt = (db: MemoryJobCardRepo, id: string, step: StepStatus, basis: MatchBasis, score: number | null, confidence: MatchConfidence | null) =>
    put(db, id, db.applyMatch(USER, id, matchOf(step, basis, score, confidence)));
  const pl = (db: MemoryJobCardRepo, id: string, patch: Parameters<MemoryJobCardRepo['applyPlan']>[2]) =>
    put(db, id, db.applyPlan(USER, id, patch));
  const qs = (db: MemoryJobCardRepo, id: string, patch: Parameters<MemoryJobCardRepo['applyQuestions']>[2]) =>
    put(db, id, db.applyQuestions(USER, id, patch));
  it('纯函数拒绝会触发 23514 的组合，合法的 partial / ready / failed 边界通过', () => {
    const bad: [Partial<JobCardRow>, string][] = [
      [{ analyze_status: 'ready', step_status: S('ok', 'ok', 'pending') }, 'job_card_status_chk'],
      [{ analyze_status: 'partial' }, 'job_card_status_chk'],
      [{ analyze_status: 'failed', step_status: S('ok', 'failed', 'skipped') }, 'job_card_status_chk'],
      [{ match_basis: 'kb', match_score: 10, confidence: 'normal' }, 'job_card_score_basis_chk'],
      [{ match_basis: 'resume', match_score: null, confidence: 'low' }, 'job_card_score_basis_chk'],
      [{ match_basis: 'none', match_score: 0, confidence: null }, 'job_card_score_basis_chk'],
      [{ match_basis: 'self', match_score: 1, confidence: 'normal' }, 'job_card_score_basis_chk'],
      [{ match_json: [] as unknown as JobCardRow['match_json'] }, 'job_card_json_chk'],
      [{ plan_json: { checklist: null } }, 'job_card_json_chk'],
      [{ questions_json: {} as unknown as JobCardRow['questions_json'] }, 'job_card_json_chk'],
      [{ title: '' }, 'title_len'], [{ title: '题'.repeat(51) }, 'title_len'],
      [{ jd_text: '岗'.repeat(49) }, 'jd_text_len'], [{ jd_text: '岗'.repeat(20_001) }, 'jd_text_len'],
      [{ progress: 25 as JobCardRow['progress'] }, 'progress'], [{ progress: null as unknown as JobCardRow['progress'] }, 'progress'],
      [{ questions_status: 'bogus' as JobCardRow['questions_status'] }, 'questions_status'],
      [{ step_status: { breakdown: 'skipped', match: 'pending', plan: 'pending' } as unknown as StepStatus }, 'step_status'],
      [{ match_basis: 'resume', match_score: 101, confidence: 'normal' }, 'match_score'],
      [{ match_basis: 'resume', match_score: 1.5, confidence: 'low' }, 'match_score'],
      [{ match_basis: 'resume', match_score: 80, confidence: 'weird' as MatchConfidence }, 'confidence'],
      [{ config_snapshot: [] as unknown as JobCardRow['config_snapshot'] }, 'config_snapshot'],
      [{ company: '司'.repeat(51) }, 'company_len'], [{ self_intro: '我'.repeat(501) }, 'self_intro_len'],
    ];
    for (const [patch, hit] of bad) expect(jobCardCheckViolations(row(patch)), hit).toEqual([hit]);
    const ok: Partial<JobCardRow>[] = [
      {},
      { analyze_status: 'partial', step_status: S('ok', 'failed', 'pending') },
      { analyze_status: 'partial', step_status: S('ok', 'skipped', 'ok') },
      { analyze_status: 'ready', step_status: OK, match_basis: 'resume', match_score: 100, confidence: 'normal' },
      { analyze_status: 'failed', step_status: S('failed', 'ok', 'ok'), match_basis: 'kb', match_score: 40, confidence: 'low' },
      { title: null as unknown as string, jd_text: null },
      { title: '😀'.repeat(50), jd_text: '😀'.repeat(50) },
      { plan_json: { strategy: [] }, questions_json: [], progress: 50 },
      { plan_json: { checklist: [] }, progress: 100, company: '', self_intro: '' },
    ];
    for (const patch of ok) expect(jobCardCheckViolations(row(patch))).toEqual([]);
  });
  it('create 写入 analyze_status=none，标题和 JD 的码点边界通过 check', async () => {
    const { db, id } = await created({ title: '数', jd_text: '😀'.repeat(50) });
    const min = holds(db, id);
    expect(min).toMatchObject({ analyze_status: 'none', progress: 0, match_basis: null });
    expect(codePointLength(min.title)).toBe(1);
    expect(codePointLength(min.jd_text ?? '')).toBe(50);
    const max = await db.create(insert({
      title: '😀'.repeat(50), jd_text: '岗'.repeat(20_000), company: '司'.repeat(50),
      self_intro: '我'.repeat(500), config_snapshot: { jobprep_daily: 3 },
    }));
    const stored = holds(db, max.id, max);
    expect(codePointLength(stored.title)).toBe(50);
    expect(codePointLength(stored.jd_text ?? '')).toBe(20_000);
    expect(stored.questions_status).toBe('none');
  });
  it('create 拒绝过短过长的 title 与 jd_text，不留下行', async () => {
    const db = repo();
    const reject = (over: Partial<JobCardInsert>) =>
      expect(db.create(insert(over))).rejects.toBeInstanceOf(JobCardConstraintError);
    for (const over of [
      { title: '' }, { title: '题'.repeat(51) }, { jd_text: '岗'.repeat(49) },
      { jd_text: '😀'.repeat(49) }, { jd_text: '岗'.repeat(20_001) },
    ]) await reject(over);
    expect(db.rows.size).toBe(0);
  });
  it('applyBreakdown：running 与拆解 ok 且后两步 pending 时 analyze 为 generating', async () => {
    const { db, id } = await created();
    const running = await bd(db, id, S('running', 'pending', 'pending'), {
      config_snapshot: { jobprep_daily: 3 }, last_error: null,
    });
    expect(running.analyze_status).toBe('generating');
    const saved = await bd(db, id, S('ok', 'pending', 'pending'), {
      breakdown_json: { summary: '拆解', weights: [{ name: 'SQL', weight: 70 }] }, last_error: null,
    });
    expect(saved.analyze_status).toBe('generating');
    expect(saved.progress).toBe(0);
    expect(saved.breakdown_json).toEqual({ summary: '拆解', weights: [{ name: 'SQL', weight: 70 }] });
  });
  it('拆解失败写入 analyze_status=failed，不改匹配分', async () => {
    const { db, id } = await created();
    await mt(db, id, S('ok', 'ok', 'pending'), 'resume', 80, 'normal');
    const row = await bd(db, id, S('failed', 'ok', 'pending'), { breakdown_json: null, last_error: 'prep.failed' });
    expect(row.analyze_status).toBe('failed');
    expect(row).toMatchObject({ match_basis: 'resume', match_score: 80, confidence: 'normal' });
  });
  it('basis=resume：0 分与 100 分，三步 ok 后 ready、progress 100', async () => {
    const { db, id } = await created();
    await bd(db, id, S('ok', 'pending', 'pending'), { breakdown_json: { summary: '拆解' } });
    const run = () => put(db, id, db.applyMatch(USER, id, { step_status: S('ok', 'running', 'pending'), last_error: null }));
    expect((await run()).match_score).toBeNull();
    expect((await mt(db, id, S('ok', 'ok', 'pending'), 'resume', 0, 'low')).match_score).toBe(0);
    expect((await run()).match_score).toBe(0);
    expect((await mt(db, id, S('ok', 'ok', 'pending'), 'resume', 100, 'normal')).confidence).toBe('normal');
    expect((await pl(db, id, { step_status: S('ok', 'ok', 'running'), progress: 0 })).analyze_status).toBe('generating');
    const ready = await pl(db, id, { step_status: OK, plan_json: PLAN, progress: 100 });
    expect(ready).toMatchObject({ analyze_status: 'ready', progress: 100, match_basis: 'resume' });
  });
  it('basis=kb 且 confidence=low，计划失败后 analyze_status=partial', async () => {
    const { db, id } = await created();
    const step = S('ok', 'ok', 'pending');
    await mt(db, id, step, 'kb', 40, 'low');
    const row = await pl(db, id, {
      step_status: { ...step, plan: 'failed' }, plan_json: null, last_error: 'prep.failed', progress: 0,
    });
    expect(row.analyze_status).toBe('partial');
    expect(row).toMatchObject({ match_basis: 'kb', confidence: 'low', match_score: 40, plan_json: null, progress: 0 });
  });
  it('basis=self 且 confidence=low，计划 skipped 后 analyze_status=partial', async () => {
    const { db, id } = await created();
    await mt(db, id, S('ok', 'ok', 'pending'), 'self', 15, 'low');
    expect((await put(db, id, db.updateStepStatus(USER, id, S('ok', 'ok', 'skipped')))).analyze_status).toBe('partial');
    const row = await pl(db, id, { progress: 0 });
    expect(row).toMatchObject({ analyze_status: 'partial', match_basis: 'self', confidence: 'low', progress: 0 });
  });
  it('basis=none 时分数和置信都为空，三步 ok 仍是 ready', async () => {
    const { db, id } = await created();
    const matched = await mt(db, id, S('ok', 'ok', 'pending'), 'none', null, null);
    expect(matched).toMatchObject({ match_score: null, confidence: null, match_basis: 'none' });
    const row = await pl(db, id, { step_status: OK, plan_json: { checklist: [] }, progress: 100 });
    expect(row).toMatchObject({ analyze_status: 'ready', match_basis: 'none', progress: 100 });
  });
  it('匹配失败清空分数，analyze_status=partial；计划再标 skipped 仍是 partial', async () => {
    const { db, id } = await created();
    await mt(db, id, S('ok', 'ok', 'pending'), 'resume', 80, 'normal');
    const mid = await put(db, id, db.applyMatch(USER, id, {
      step_status: S('ok', 'failed', 'pending'),
      match_json: null, match_score: null, match_basis: null, confidence: null, last_error: 'prep.failed',
    }));
    expect(mid).toMatchObject({ analyze_status: 'partial', match_basis: null, match_score: null });
    expect((await put(db, id, db.updateStepStatus(USER, id, S('ok', 'failed', 'skipped')))).analyze_status).toBe('partial');
    const row = await pl(db, id, { progress: 0 });
    expect(row.analyze_status).toBe('partial');
    expect(row.step_status).toEqual(S('ok', 'failed', 'skipped'));
    expect(row.progress).toBe(0);
  });
  it('ready 之后押题 generating / ready / failed，progress 只有 50 或 100', async () => {
    const { db, id } = await created();
    await pl(db, id, { step_status: OK, plan_json: { checklist: [] }, progress: 100 });
    const generating = await qs(db, id, { questions_status: 'generating', progress: 50, last_error: null, config_snapshot: { feature_questions_enabled: true } });
    expect(generating).toMatchObject({ analyze_status: 'ready', progress: 50, questions_json: null });
    const questions = [{ id: 'q1', stem: '说口径', basis: 'jd', status: 'new' }];
    expect((await qs(db, id, { questions_status: 'ready', questions_json: questions, generic_questions: false, progress: 100, last_error: null })).questions_status).toBe('ready');
    const kept = await qs(db, id, { questions_json: [{ ...questions[0], status: 'done' }] });
    expect(kept).toMatchObject({ progress: 100, analyze_status: 'ready', questions_json: [{ id: 'q1', stem: '说口径', basis: 'jd', status: 'done' }] });
    expect((await qs(db, id, { questions_status: 'failed', questions_json: questions, generic_questions: false, progress: 100, last_error: 'prep.failed' })).questions_status).toBe('failed');
    const fresh = await created({ title: '第二张' });
    await pl(fresh.db, fresh.id, { step_status: OK, progress: 100 });
    const row = await qs(fresh.db, fresh.id, { questions_status: 'failed', questions_json: null, generic_questions: false, progress: 50, last_error: 'prep.failed' });
    expect(row).toMatchObject({ analyze_status: 'ready', questions_json: null, progress: 50 });
  });
  it('只改 checklist 不改 analyze_status；缺 checklist 键的 plan 对象仍通过', async () => {
    const { db, id } = await created();
    await pl(db, id, { step_status: OK, plan_json: { strategy: [{ title: '先看数' }] }, progress: 100 });
    const row = await pl(db, id, { checklist: [{ id: 'c1', text: '看口径', done: true }] });
    expect(row).toMatchObject({ analyze_status: 'ready', progress: 100 });
    expect(row.plan_json).toEqual({ strategy: [{ title: '先看数' }], checklist: [{ id: 'c1', text: '看口径', done: true }] });
    const next = await pl(db, id, { plan_json: null, checklist: [] });
    expect(next.plan_json).toEqual({ checklist: [] });
    expect(next.analyze_status).toBe('ready');
  });
  it('计划 running 时是 generating；拆解再失败变成 failed；软删后 check 仍通过', async () => {
    const { db, id } = await created({ self_intro: '做过数仓' });
    await mt(db, id, OK, 'resume', 88, 'normal');
    await pl(db, id, { step_status: OK, plan_json: { checklist: [] }, progress: 100 });
    const generating = await pl(db, id, { step_status: S('ok', 'ok', 'running'), progress: 0 });
    expect(generating).toMatchObject({ analyze_status: 'generating', match_score: 88 });
    const still = await bd(db, id, S('failed', 'ok', 'running'), { last_error: 'prep.failed' });
    expect(still).toMatchObject({ analyze_status: 'generating', match_basis: 'resume' });
    const broken = await bd(db, id, S('failed', 'ok', 'pending'), { last_error: 'prep.failed' });
    expect(broken.analyze_status).toBe('failed');
    const stored = await put(db, id, db.delete(USER, id));
    expect(stored.deleted_at).toBeTruthy();
    expect(stored).toMatchObject({ jd_text: null, title: '数据开发', match_score: null, match_basis: null, plan_json: null, analyze_status: 'failed' });
  });
  it('匹配 skipped 且拆解 ok 时是 partial；四条 basis 依次覆盖不留下非法分数', async () => {
    const { db, id } = await created();
    const bases: [MatchBasis, number | null, MatchConfidence | null][] = [
      ['resume', 70, 'low'], ['kb', 20, 'low'], ['self', 5, 'low'], ['none', null, null],
    ];
    for (const [basis, score, confidence] of bases) {
      const saved = await mt(db, id, S('ok', 'ok', 'pending'), basis, score, confidence);
      expect(saved).toMatchObject({ match_basis: basis, match_score: score, confidence });
    }
    const row = await put(db, id, db.updateStepStatus(USER, id, S('ok', 'skipped', 'pending')));
    expect(row).toMatchObject({ analyze_status: 'partial', match_basis: 'none', match_score: null });
  });
  it('跨用户的四次写入返回 null，原来的 ready 行不变且仍满足 check', async () => {
    const { db, id } = await created();
    await pl(db, id, { step_status: OK, plan_json: { checklist: [] }, progress: 100 });
    const before = structuredClone(holds(db, id));
    expect(await db.applyBreakdown(OTHER, id, { step_status: S('failed', 'ok', 'ok') })).toBeNull();
    expect(await db.applyMatch(OTHER, id, matchOf(OK, 'kb', 1, 'normal'))).toBeNull();
    expect(await db.applyPlan(OTHER, id, { progress: 0, plan_json: { checklist: null } })).toBeNull();
    expect(await db.applyQuestions(OTHER, id, { questions_status: 'ready', questions_json: { id: 'q' } as unknown as JobCardRow['questions_json'], progress: 25 as unknown as JobCardRow['progress'] })).toBeNull();
    expect(holds(db, id)).toEqual(before);
    expect(before.analyze_status).toBe('ready');
  });
});
