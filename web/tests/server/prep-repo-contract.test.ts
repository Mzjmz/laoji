import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { JOB_CARD_COLS, SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import {
  JOB_CARD_COLUMNS,
  type JobCardRepo,
  type JobCardRow,
  type StepStatus,
} from '@/server/prep/repo/types';

export const USER = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const CARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const GONE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const FOREIGN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MISSING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AT = '2026-10-28T00:00:00.000Z';
const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };

// prettier-ignore
const BLANK: Omit<JobCardRow, 'id' | 'user_id' | 'jd_text'> = {
  title: '数据开发', company: '老己', jd_file_id: null, resume_file_id: null, self_intro: null,
  resume_snapshot: null, j14_free_regen_used: false, config_snapshot: null,
  step_status: { ...PENDING }, analyze_status: 'none', questions_status: 'none',
  match_score: null, match_basis: null, confidence: null, breakdown_json: null, match_json: null,
  plan_json: null, questions_json: null, generic_questions: false, progress: 0, stale: false,
  last_error: null, created_at: AT, updated_at: AT, deleted_at: null,
  redact_status: null, redact_fail_reason: null, j14_free_pending: false,
};

type Filter = { op: 'eq' | 'is'; col: string; val: unknown };
// prettier-ignore
type Query = { op: 'select' | 'update'; filters: Filter[]; payload: Record<string, unknown> | null; select: string | null };

function clock() {
  let t = Date.parse(AT);
  return () => new Date((t += 1000));
}

function row(over: Partial<JobCardRow> & Pick<JobCardRow, 'id' | 'user_id'>): JobCardRow {
  return { ...structuredClone(BLANK), jd_text: '岗'.repeat(50), ...over };
}

function same(item: JobCardRow, filters: Filter[]) {
  return filters.every((f) => {
    const value = item[f.col as keyof JobCardRow];
    if (f.op === 'is') return f.val === null ? value == null : value === f.val;
    return value === f.val;
  });
}

/** 只实现本仓库用到的 job_card 链。update 时模拟 0002 set_updated_at。 */
function jobCardClient(seed: JobCardRow[], now: () => Date) {
  const rows = seed.map((item) => structuredClone(item));
  const queries: Query[] = [];
  const chain = (op: Query['op'], payload: Record<string, unknown> | null) => {
    const filters: Filter[] = [];
    let select: string | null = null;
    // prettier-ignore
    const api = {
      select(cols: string) { select = cols; return api; },
      eq(col: string, val: unknown) { filters.push({ op: 'eq' as const, col, val }); return api; },
      is(col: string, val: unknown) { filters.push({ op: 'is' as const, col, val }); return api; },
      maybeSingle() {
        queries.push({ op, filters: filters.map((item) => ({ ...item })), payload: payload ? structuredClone(payload) : null, select });
        const matched = rows.filter((item) => same(item, filters));
        if (op === 'select') return Promise.resolve({ data: matched[0] ? structuredClone(matched[0]) : null, error: null });
        const target = matched[0];
        if (!target) return Promise.resolve({ data: null, error: null });
        if (payload) Object.assign(target, structuredClone(payload));
        target.updated_at = now().toISOString();
        return Promise.resolve({ data: structuredClone(target), error: null });
      },
    };
    return api;
  };
  const client = {
    from(table: string) {
      if (table !== 'job_card') throw new Error(`unexpected table ${table}`);
      return {
        select: (cols: string) => chain('select', null).select(cols),
        update: (payload: Record<string, unknown>) => chain('update', payload),
      };
    },
  };
  return { client: client as unknown as SupabaseClient, queries, rows };
}

function errOf(e: unknown) {
  const err = e as { name?: string; field?: string; reason?: string };
  // prettier-ignore
  return { error: { name: err.name ?? null, field: err.field ?? null, reason: err.reason ?? null } };
}

export async function script(repo: JobCardRepo) {
  const out: Record<string, unknown> = {};
  const put = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = await fn();
    } catch (e) {
      out[name] = errOf(e);
    }
  };
  const st = (over: Partial<StepStatus>): StepStatus => ({ ...PENDING, ...over });
  const ok1 = st({ breakdown: 'ok' });
  const ok2 = st({ breakdown: 'ok', match: 'ok' });
  const ok3 = st({ breakdown: 'ok', match: 'ok', plan: 'ok' });
  const bad = { breakdown: 'skipped', match: 'pending', plan: 'pending' } as unknown as StepStatus;
  const toggled = [{ id: 'c1', text: '看 JD', done: true, target_category_id: null }];
  // prettier-ignore
  const matchOk: Parameters<JobCardRepo['applyMatch']>[2] = { step_status: ok2, match_json: { score: 80, basis: 'resume' }, match_score: 80, match_basis: 'resume', confidence: 'normal', last_error: null };
  // prettier-ignore
  const calls: Array<[string, () => Promise<unknown>]> = [
    ['checklist-empty', () => repo.applyPlan(USER, CARD, { checklist: [] })],
    ['breakdown-running', () => repo.applyBreakdown(USER, CARD, { step_status: st({ breakdown: 'running' }), config_snapshot: { feature_questions_enabled: false, jobprep_daily: 3 }, last_error: null })],
    ['breakdown-failed', () => repo.applyBreakdown(USER, CARD, { step_status: st({ breakdown: 'failed' }), breakdown_json: null, last_error: 'prep.failed' })],
    ['breakdown-ok', () => repo.applyBreakdown(USER, CARD, { step_status: ok1, breakdown_json: { summary: '拆' }, last_error: null })],
    ['breakdown-isolated', async () => {
      const patch = { step_status: ok1, breakdown_json: { summary: '拆' } };
      const saved = await repo.applyBreakdown(USER, CARD, patch);
      patch.breakdown_json.summary = '改入参';
      const json = saved?.breakdown_json as { summary?: string } | null;
      if (json) json.summary = '改返回';
      return repo.get(USER, CARD);
    }],
    ['match-ok', () => repo.applyMatch(USER, CARD, matchOk)],
    ['match-error-only', () => repo.applyMatch(USER, CARD, { step_status: ok2, last_error: 'temp' })],
    ['match-clear', () => repo.applyMatch(USER, CARD, { step_status: st({ breakdown: 'ok', match: 'failed' }), match_json: null, match_score: null, match_basis: null, confidence: null, last_error: 'prep.failed' })],
    ['match-restored', () => repo.applyMatch(USER, CARD, matchOk)],
    ['plan-running', () => repo.applyPlan(USER, CARD, { step_status: st({ breakdown: 'ok', match: 'ok', plan: 'running' }), last_error: null, progress: 0 })],
    ['plan-ok', () => repo.applyPlan(USER, CARD, { step_status: ok3, plan_json: { checklist: [{ id: 'c1', text: '看 JD', done: false, target_category_id: null }], strategy: [{ title: '稳', why: '因为', action: '做', follow_up: '再看' }] }, last_error: null, progress: 100 })],
    ['checklist-toggle', () => repo.applyPlan(USER, CARD, { checklist: toggled })],
    ['plan-and-checklist', () => repo.applyPlan(USER, CARD, { plan_json: { strategy: [{ title: '新' }], checklist: [{ id: 'old' }] }, checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }] })],
    ['questions-generating', () => repo.applyQuestions(USER, CARD, { questions_status: 'generating', progress: 50, last_error: null, config_snapshot: { feature_questions_enabled: true, jobprep_daily: 3 } })],
    ['questions-ready', () => repo.applyQuestions(USER, CARD, { questions_status: 'ready', questions_json: [{ id: 'q1', stem: '题', status: 'new' }], generic_questions: true, progress: 100, last_error: null })],
    ['questions-json-only', () => repo.applyQuestions(USER, CARD, { questions_json: [{ id: 'q1', stem: '题', status: 'practiced' }] })],
    ['questions-generic-false', () => repo.applyQuestions(USER, CARD, { generic_questions: false })],
    ['plan-progress-zero', () => repo.applyPlan(USER, CARD, { progress: 0, last_error: 'prep.failed' })],
    ['questions-touch', () => repo.applyQuestions(USER, CARD, {})],
    ['read-back', () => repo.get(USER, CARD)],
    ['cross-breakdown', () => repo.applyBreakdown(OTHER, CARD, { step_status: st({ breakdown: 'failed' }), last_error: 'x' })],
    ['cross-match', () => repo.applyMatch(OTHER, CARD, { step_status: st({ match: 'failed' }), match_score: 1 })],
    ['cross-plan', () => repo.applyPlan(OTHER, CARD, { checklist: toggled, progress: 100 })],
    ['cross-questions', () => repo.applyQuestions(OTHER, CARD, { questions_status: 'failed', questions_json: null })],
    ['read-after-cross', () => repo.get(USER, CARD)],
    ['missing', () => repo.applyPlan(USER, MISSING, { progress: 100 })],
    ['deleted', () => repo.applyBreakdown(USER, GONE, { step_status: st({ breakdown: 'failed' }), last_error: 'x' })],
    ['bad-breakdown', () => repo.applyBreakdown(USER, CARD, { step_status: bad })],
    ['read-after-bad', () => repo.get(USER, CARD)],
    ['bad-match', () => repo.applyMatch(USER, CARD, { step_status: bad })],
    ['bad-plan', () => repo.applyPlan(USER, CARD, { step_status: bad })],
    ['read-foreign', () => repo.get(OTHER, FOREIGN)],
  ];
  for (const [name, fn] of calls) await put(name, fn);
  return out;
}

describe('JobCardRepo 步骤落库', () => {
  it('AC-09-2 AC-09-8 AC-09-9 AC-09-15 AC-09-40 内存与 Supabase 同一组步骤结果一致，跨用户 id 返回 null', async () => {
    const seed = [
      row({ id: CARD, user_id: USER }),
      row({ id: GONE, user_id: USER, title: '已删', deleted_at: AT }),
      row({ id: FOREIGN, user_id: OTHER, title: '别人的卡', breakdown_json: { summary: '别动' } }),
    ];
    const kept = seed.map((item) => structuredClone(item));
    const memory = new MemoryJobCardRepo(clock());
    for (const item of seed) memory.rows.set(item.id, structuredClone(item));
    const fake = jobCardClient(seed, clock());
    const memoryOut = await script(memory);
    const supabaseOut = await script(new SupabaseJobCardRepo(fake.client));
    expect(supabaseOut).toEqual(memoryOut);

    const at = (name: string) => memoryOut[name] as JobCardRow;
    // prettier-ignore
    {
      expect(at('breakdown-failed')).toMatchObject({ analyze_status: 'failed', breakdown_json: null, last_error: 'prep.failed', title: '数据开发' });
      expect(at('breakdown-running').analyze_status).toBe('generating');
      expect(at('breakdown-isolated').breakdown_json).toEqual({ summary: '拆' });
      expect(at('match-error-only').match_score).toBe(80);
      expect(at('match-clear')).toMatchObject({ match_score: null, match_json: null, analyze_status: 'partial' });
      expect(at('plan-running').plan_json).toEqual({ checklist: [] });
      expect(at('plan-ok')).toMatchObject({ analyze_status: 'ready', progress: 100 });
      expect(at('checklist-toggle').analyze_status).toBe('ready');
      expect(at('checklist-toggle').plan_json).toMatchObject({ checklist: [{ id: 'c1', done: true }], strategy: [{ title: '稳' }] });
      expect(at('plan-and-checklist').plan_json).toEqual({ strategy: [{ title: '新' }], checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }] });
      expect(at('questions-generating').questions_json).toBeNull();
      expect(at('questions-json-only')).toMatchObject({ questions_status: 'ready', questions_json: [{ id: 'q1', status: 'practiced' }] });
      expect(at('questions-generic-false').generic_questions).toBe(false);
      expect(at('questions-generic-false').questions_json).toEqual(at('questions-json-only').questions_json);
      expect(at('plan-progress-zero')).toMatchObject({ progress: 0, analyze_status: 'ready' });
      expect(at('plan-progress-zero').plan_json).toEqual(at('plan-and-checklist').plan_json);
      const { updated_at: touchedAt, ...touchedRest } = at('questions-touch');
      const { updated_at: zeroAt, ...zeroRest } = at('plan-progress-zero');
      expect(touchedAt > zeroAt).toBe(true);
      expect(touchedRest).toEqual(zeroRest);
      expect(at('read-back')).toEqual(at('questions-touch'));
      expect(at('read-after-cross')).toEqual(at('read-back'));
      expect(at('read-after-bad')).toEqual(at('read-back'));
      for (const name of ['cross-breakdown', 'cross-match', 'cross-plan', 'cross-questions', 'missing', 'deleted']) expect(memoryOut[name]).toBeNull();
      const invalid = { error: { name: 'JobCardConstraintError', field: 'step_status', reason: 'invalid' } };
      expect([memoryOut['bad-breakdown'], memoryOut['bad-match'], memoryOut['bad-plan']]).toEqual([invalid, invalid, invalid]);
      expect(memoryOut['read-foreign']).toEqual(kept.find((item) => item.id === FOREIGN));
      const columns = new Set<string>(JOB_CARD_COLUMNS);
      expect(fake.queries.length).toBeGreaterThan(0);
      for (const query of fake.queries) {
        const userId = query.filters.find((item) => item.col === 'user_id' && item.op === 'eq')?.val;
        expect([USER, OTHER]).toContain(userId);
        expect(query.filters).toContainEqual({ op: 'eq', col: 'id', val: expect.any(String) });
        expect(query.filters).toContainEqual({ op: 'is', col: 'deleted_at', val: null });
        expect(query.select).toBe(JOB_CARD_COLS);
        if (query.op !== 'update') continue;
        expect(userId).toBe(USER);
        for (const key of Object.keys(query.payload ?? {})) expect(columns.has(key)).toBe(true);
        for (const key of ['checklist', 'phase', 'redact_status']) expect(query.payload).not.toHaveProperty(key);
      }
      const stored = (rows: Iterable<JobCardRow>, id: string) => [...rows].find((item) => item.id === id);
      for (const id of [GONE, FOREIGN]) {
        const snap = kept.find((item) => item.id === id);
        expect(stored(fake.rows, id)).toEqual(snap);
        expect(stored(memory.rows.values(), id)).toEqual(snap);
      }
    }
  });
});
