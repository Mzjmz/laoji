/** AC-09-17a / AC-09-25 / AC-09-43 / AC-09-52：两种岗位卡仓库的失败步重试。#486 计数仍在事件上。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/retry/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { setDeps } from '@/server/kb/context';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { GatewayResult } from '@/server/llm/gateway';
import { setBreakdownCircuitReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setPrepDeps } from '@/server/prep/deps';
import { setMatchCards } from '@/server/prep/match-service';
import { clearPrepReservations } from '@/server/prep/reservation';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardRow } from '@/server/prep/repo/types';
import { clearRetryLedger, retryReservation } from '@/server/prep/retry';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const DAY = '2026-10-28';
const AT = '2026-10-28T02:00:00.000Z';
const DAY_END = Date.parse('2026-10-28T16:00:00.000Z');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const ORIGINAL = process.env.PREP_REPO;
const skills = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const matchSkills = [
  { name: 'Hive', level: 'gap', evidence: [] },
  { name: 'Spark', level: 'partial', evidence: [] },
  { name: '沟通', level: 'mastered', evidence: [] },
];
const planOk = { checklist: [{ text: '补一条指标口径笔记' }] };
type Mode = 'memory' | 'supabase';
type Kind = 'match' | 'plan';
type Filter = { op: 'eq' | 'is'; col: string; val: unknown };
type Body = Record<string, unknown> | null;

const state = { now: Date.parse(AT), mode: 'ok' as 'ok' | 'step2' | 'step3' };
const scenes: string[] = [];
const llm: Llm = {
  async chat(req) {
    scenes.push(req.scene);
    const bad =
      (req.scene === 'job_match' && state.mode === 'step2') ||
      (req.scene === 'job_plan' && state.mode === 'step3');
    const content = bad
      ? '{}'
      : JSON.stringify(req.scene === 'job_match' ? { skills: matchSkills } : planOk);
    const out: GatewayResult = {
      content,
      model: 'grok-4.3',
      attempts: 1,
      usage: ZERO,
      cost_usd: 0,
    };
    return out;
  },
  async *stream() {
    throw new Error('unused');
  },
};

let kb: MemoryRepo;
let supaRows: JobCardRow[] = [];
const usage = () => {
  const row = kb.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
};
const details = (body: Body) =>
  body?.details && typeof body.details === 'object' && !Array.isArray(body.details)
    ? (body.details as Record<string, unknown>)
    : {};
const keyOf = (body: Body) => resolveError(body as ApiErrorBody, 'prep').key;
const post = (id: string) =>
  call(POST, 'POST', { params: { jobCardId: id }, path: `/job-cards/${id}/retry` });
const retries = (name: string) => kb.events.filter((ev) => ev.name === name);
const reset = () => {
  setDeps(null);
  setPrepCardDb(null);
  setPrepDeps(null);
  setMatchCards(null);
  clearRetryLedger();
  clearPrepReservations();
  setBreakdownCircuitReader(null);
};

function same(item: JobCardRow, filters: Filter[]) {
  return filters.every((f) => {
    const value = item[f.col as keyof JobCardRow];
    return f.op === 'is' ? (f.val === null ? value == null : value === f.val) : value === f.val;
  });
}

function jobCardClient(now: () => Date): SupabaseClient {
  const chain = (kind: 'select' | 'update', payload: Record<string, unknown> | null) => {
    const filters: Filter[] = [];
    const api = {
      select: () => api,
      eq(col: string, val: unknown) {
        filters.push({ op: 'eq', col, val });
        return api;
      },
      is(col: string, val: unknown) {
        filters.push({ op: 'is', col, val });
        return api;
      },
      maybeSingle() {
        const hit = supaRows.filter((item) => same(item, filters))[0];
        if (kind === 'update' && hit && payload) {
          Object.assign(hit, structuredClone(payload));
          hit.updated_at = now().toISOString();
        }
        const data =
          kind === 'update' && (!hit || !payload) ? null : hit ? structuredClone(hit) : null;
        return Promise.resolve({ data, error: null });
      },
    };
    return api;
  };
  return {
    from(table: string) {
      if (table !== 'job_card') throw new Error(`unexpected table ${table}`);
      return {
        select: () => chain('select', null),
        update: (payload: Record<string, unknown>) => chain('update', payload),
      };
    },
  } as unknown as SupabaseClient;
}

function blank(id: string, kind: Kind): JobCardRow {
  const failed = kind === 'match';
  return {
    id,
    user_id: UID,
    title: '数据开发',
    company: null,
    jd_text: JD,
    jd_file_id: null,
    resume_file_id: null,
    self_intro: null,
    resume_snapshot: null,
    j14_free_regen_used: false,
    config_snapshot: null,
    step_status: {
      breakdown: 'ok',
      match: failed ? 'failed' : 'ok',
      plan: failed ? 'skipped' : 'failed',
    },
    analyze_status: 'partial',
    questions_status: 'none',
    match_score: null,
    match_basis: failed ? null : 'none',
    confidence: null,
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills },
    match_json: failed
      ? null
      : { skills: matchSkills, basis: 'none', score: null, confidence: null },
    plan_json: null,
    questions_json: null,
    generic_questions: false,
    progress: 0,
    stale: false,
    last_error: 'prep.failed',
    created_at: AT,
    updated_at: AT,
    deleted_at: null,
    redact_status: null,
    redact_fail_reason: null,
    j14_free_pending: false,
  };
}

function put(store: Mode, kind: Kind) {
  const row = blank(crypto.randomUUID(), kind);
  if (store === 'memory') prepCardDb().repo.rows.set(row.id, row);
  else supaRows.push(row);
  return row.id;
}

function supaRepo() {
  return new SupabaseJobCardRepo(jobCardClient(() => new Date(state.now)));
}

async function readRow(store: Mode, id: string) {
  if (store === 'memory') return prepCardDb().repo.get(UID, id);
  return supaRepo().get(UID, id);
}

function stamp(store: Mode, id: string, at: string) {
  const row =
    store === 'memory' ? prepCardDb().repo.rows.get(id) : supaRows.find((item) => item.id === id);
  if (!row) throw new Error('missing card');
  row.updated_at = at;
}

describe.each(['memory', 'supabase'] as const)('失败步重试仓库 %s', (mode) => {
  const other = mode === 'memory' ? 'supabase' : 'memory';
  const seed = (kind: Kind) => put(mode, kind);

  beforeEach(() => {
    state.now = Date.parse(AT);
    state.mode = 'ok';
    scenes.length = 0;
    supaRows = [];
    kb = new MemoryRepo();
    reset();
    const ctx = memCtx(kb);
    setDeps({
      ...ctx,
      llm,
      clock: { now: () => new Date(state.now) },
      tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
    });
    if (mode === 'supabase') {
      process.env.PREP_REPO = 'supabase';
      setPrepDeps({ repo: supaRepo() });
    } else delete process.env.PREP_REPO;
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = ORIGINAL;
    reset();
  });

  it('AC-09-17a 步骤 2 重试成功只结算 1 次，配额已满也不拦，另一仓库不动', async () => {
    const id = seed('match');
    const foreign = put(other, 'match');
    await kb.reserveQuota(UID, 'jobprep_daily', DAY);
    const ok = await post(id);
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({
      analyze_status: 'ready',
      phase: 'done',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    expect(ok.body?.code).toBeUndefined();
    expect(scenes).toEqual(['job_match', 'job_plan']);
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(retryReservation(id)?.status).toBe('settled');
    expect(await readRow(mode, id)).toMatchObject({ step_status: { match: 'ok', plan: 'ok' } });
    expect(await readRow(other, foreign)).toMatchObject({ step_status: { match: 'failed' } });
    expect((await post(foreign)).status).toBe(404);
    expect(scenes).toEqual(['job_match', 'job_plan']);

    state.mode = 'step2';
    const full = seed('match');
    kb.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 10, reserved: 1 }]);
    const kept = await post(full);
    expect(kept.status).toBe(202);
    expect(kept.body?.phase).toBe('awaiting_retry');
    expect(kept.body?.code).toBeUndefined();
    expect(usage()).toEqual({ used: 10, reserved: 1 });
    expect(retryReservation(full)).toMatchObject({ status: 'reserved', phase: 'awaiting_retry' });
  });

  it('AC-09-25 第 4 次达每卡上限且不调模型，跨日后步骤 3 仍不扣次', async () => {
    state.mode = 'step3';
    const id = seed('plan');
    kb.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 1, reserved: 0 }]);
    for (let i = 0; i < 3; i += 1) expect((await post(id)).status).toBe(202);
    const denied = await post(id);
    expect(denied.status).toBe(429);
    expect(denied.body?.code).toBe('RETRY_LIMIT');
    expect(details(denied.body).scope).toBe('card');
    expect(keyOf(denied.body)).toBe('prep.retry_limit_card');
    expect(scenes).toHaveLength(3);
    expect(retries('jd_analyze_step_retry')).toHaveLength(3);
    state.now = DAY_END;
    state.mode = 'ok';
    const again = await post(id);
    expect(again.status).toBe(202);
    expect(again.body?.analyze_status).toBe('ready');
    expect(usage()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-43 第 11 次每用户重试返回 scope=user 且不调用模型', async () => {
    state.mode = 'step3';
    const cards = [seed('plan'), seed('plan'), seed('plan'), seed('plan')];
    kb.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 1, reserved: 0 }]);
    for (const id of cards.slice(0, 3)) {
      for (let i = 0; i < 3; i += 1) expect((await post(id)).status).toBe(202);
    }
    const fourth = cards[3];
    if (!fourth) throw new Error('missing card');
    expect((await post(fourth)).status).toBe(202);
    const denied = await post(fourth);
    expect(denied.status).toBe(429);
    expect(denied.body?.code).toBe('RETRY_LIMIT');
    expect(details(denied.body).scope).toBe('user');
    expect(keyOf(denied.body)).toBe('prep.retry_limit_user');
    expect(scenes).toHaveLength(10);
  });

  it('AC-09-52 受理日 24:00 后 RETRY_EXPIRED，释放预留且不调用模型', async () => {
    const id = seed('match');
    await kb.reserveQuota(UID, 'jobprep_daily', DAY);
    state.now = DAY_END;
    const denied = await post(id);
    expect(denied.status).toBe(409);
    expect(denied.body?.code).toBe('RETRY_EXPIRED');
    expect(keyOf(denied.body)).toBe('prep.retry_expired');
    expect(usage()).toEqual({ used: 0, reserved: 0 });
    expect(retryReservation(id)?.releaseReason).toBe('retry_expired');
    expect(scenes).toEqual([]);
  });

  it('AC-09-25 AC-09-43 AC-09-52 清空进程账本后次数仍在事件上，受理日不跟卡的 updated_at', async () => {
    state.mode = 'step3';
    const planId = seed('plan');
    kb.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 1, reserved: 0 }]);
    for (let i = 0; i < 3; i += 1) expect((await post(planId)).status).toBe(202);
    clearRetryLedger();
    expect(retryReservation(planId)).toBeNull();
    expect(retries('jd_analyze_step_retry')).toHaveLength(3);
    const cardDenied = await post(planId);
    expect(cardDenied.status).toBe(429);
    expect(details(cardDenied.body).scope).toBe('card');
    const rows = kb.usage.get(`${UID}:${DAY}`) ?? [];
    expect(rows.some((item) => item.key.startsWith('job_step_retry'))).toBe(false);
    kb.publicConfig.job_step_retry_user_daily = 3;
    const next = seed('plan');
    clearRetryLedger();
    const userDenied = await post(next);
    expect(userDenied.status).toBe(429);
    expect(details(userDenied.body).scope).toBe('user');
    expect(retries('jd_analyze_step_retry')).toHaveLength(3);
    expect(scenes).toHaveLength(3);

    kb.publicConfig.job_step_retry_user_daily = 10;
    state.mode = 'step2';
    const matchId = seed('match');
    await kb.reserveQuota(UID, 'jobprep_daily', DAY);
    expect((await post(matchId)).status).toBe(202);
    expect(await kb.getJobprepRetryReservation(UID, matchId)).toMatchObject({
      quotaDate: DAY,
      status: 'reserved',
      phase: 'awaiting_retry',
    });
    stamp(mode, matchId, '2026-10-29T01:00:00.000Z');
    clearRetryLedger();
    state.now = DAY_END;
    const before = scenes.length;
    const expired = await post(matchId);
    expect(expired.status).toBe(409);
    expect(expired.body?.code).toBe('RETRY_EXPIRED');
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(retryReservation(matchId)?.releaseReason).toBe('retry_expired');
    expect(scenes).toHaveLength(before);
  });
});
