import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postBreakdown } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import { GET as getCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import { POST as postCard } from '@/app/api/v1/job-cards/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
} from '@/server/llm';
import type { ProviderRequest } from '@/server/llm/types';
import { breakdownCards, setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setPrepDeps } from '@/server/prep/deps';
import { matchCards, setMatchCards } from '@/server/prep/match-service';
import { runPrepPipeline, setPrepReservations } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { JobCardRow } from '@/server/prep/repo/types';
import { clearPrepReservations } from '@/server/prep/reservation';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const DAY = '2026-10-28';
const AT = '2026-10-28T02:00:00.000Z';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ORIGINAL = process.env.PREP_REPO;
const skills = [
  { name: 'Hive', kind: 'hard', weight: 40 },
  { name: 'Spark', kind: 'hard', weight: 30 },
  { name: '沟通', kind: 'soft', weight: 30 },
];
const good = {
  summary: '这个岗位要做离线数仓和指标口径。',
  skills,
  career_paths: [
    { track: 'tech_expert', desc: '深耕计算引擎' },
    { track: 'biz_expert', desc: '对齐指标口径' },
    { track: 'general', desc: '数据质量可迁移' },
  ],
};
const matchOk = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const planOk = { checklist: [{ text: '补一条指标口径笔记' }] };
const PENDING = {
  breakdown: 'pending' as const,
  match: 'pending' as const,
  plan: 'pending' as const,
};

type Filter = { op: 'eq' | 'is'; col: string; val: unknown };

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function same(item: JobCardRow, filters: Filter[]) {
  return filters.every((f) => {
    const value = item[f.col as keyof JobCardRow];
    return f.op === 'is' ? (f.val === null ? value == null : value === f.val) : value === f.val;
  });
}

function inserted(payload: Record<string, unknown>, at: string): JobCardRow {
  const text = (key: string) => (payload[key] as string | null) ?? null;
  return {
    id: crypto.randomUUID(),
    user_id: String(payload.user_id),
    title: String(payload.title),
    company: text('company'),
    jd_text: text('jd_text'),
    jd_file_id: text('jd_file_id'),
    resume_file_id: text('resume_file_id'),
    self_intro: text('self_intro'),
    resume_snapshot: text('resume_snapshot'),
    j14_free_regen_used: false,
    j14_free_pending: false,
    config_snapshot: (payload.config_snapshot as JobCardRow['config_snapshot']) ?? null,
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
    redact_status:
      payload.redact_status === 'ok' || payload.redact_status === 'failed'
        ? payload.redact_status
        : null,
    redact_fail_reason:
      payload.redact_fail_reason === 'timeout' ||
      payload.redact_fail_reason === 'strong_rule_hit' ||
      payload.redact_fail_reason === 'model_error'
        ? payload.redact_fail_reason
        : null,
  };
}

function jobCardClient(now: () => Date) {
  const rows: JobCardRow[] = [];
  const chain = (
    kind: 'select' | 'update' | 'insert',
    payload: Record<string, unknown> | null,
    countMode: boolean,
  ) => {
    const filters: Filter[] = [];
    const exec = (mode: 'one' | 'count') => {
      const matched = rows.filter((item) => same(item, filters));
      if (kind === 'insert' && payload) {
        const row = inserted(payload, now().toISOString());
        rows.push(row);
        return { data: structuredClone(row), error: null, count: null };
      }
      if (mode === 'count') return { data: null, error: null, count: matched.length };
      if (kind === 'update') {
        const target = matched[0];
        if (!target || !payload) return { data: null, error: null, count: null };
        Object.assign(target, structuredClone(payload));
        target.updated_at = now().toISOString();
        return { data: structuredClone(target), error: null, count: null };
      }
      return { data: matched[0] ? structuredClone(matched[0]) : null, error: null, count: null };
    };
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
      maybeSingle: () => Promise.resolve(exec('one')),
      single: () => Promise.resolve(exec('one')),
      then(onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
        return Promise.resolve(exec(countMode ? 'count' : 'one')).then(onFulfilled, onRejected);
      },
    };
    return api;
  };
  const client = {
    from(table: string) {
      if (table !== 'job_card') throw new Error(`unexpected table ${table}`);
      return {
        select: (_cols?: string, opts?: { head?: boolean }) =>
          chain('select', null, opts?.head === true),
        insert: (payload: Record<string, unknown>) => chain('insert', payload, false),
        update: (payload: Record<string, unknown>) => chain('update', payload, false),
      };
    },
  };
  return client as unknown as SupabaseClient;
}

function reset() {
  clearRateLimitMemory();
  clearPrepReservations();
  setPrepReservations(null);
  setBreakdownCards(null);
  setMatchCards(null);
  setBreakdownFlagReader(null);
  setPrepCardDb(null);
  setPrepDeps(null);
  setDeps(null);
}

describe('解析链共用仓库', () => {
  let mode: 'step2' | 'ok' = 'step2';

  beforeEach(() => {
    reset();
    mode = 'step2';
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = ORIGINAL;
    reset();
    vi.restoreAllMocks();
  });

  it('建卡、解析部分失败、查卡在假 Supabase 上通过，成功只结算一次', async () => {
    const kb = new MemoryRepo();
    const base = memCtx(kb, UID, new MockEmbedder());
    const repo = new SupabaseJobCardRepo(jobCardClient(() => new Date(AT)));
    const decoy = new MemoryJobCardRepo(() => new Date(AT));
    const provider = new MockProvider({
      reply: (req: ProviderRequest) => {
        if (req.scene === 'job_analyze') return JSON.stringify(good);
        if (req.scene === 'job_match') return JSON.stringify(mode === 'step2' ? {} : matchOk);
        return JSON.stringify(planOk);
      },
    });
    const gw = new LLMGateway({
      provider,
      config: new ConfigProvider(new StaticConfigSource({}), 0),
      log: new InMemoryLogWriter(),
      env: { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' },
      sleep: async () => {},
      timeoutMsOverride: 30,
    });
    const llm: Llm = {
      chat: (req) => gw.chat(req),
      async *stream() {
        throw new Error('unused');
      },
    };
    setDeps({
      repo: kb,
      clock: base.clock,
      embedder: base.embedder,
      llm,
      tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
    setPrepDeps({ repo });
    setPrepCardDb(new PrepCardDb(repo as unknown as MemoryJobCardRepo));
    setBreakdownCards(decoy);
    setMatchCards(decoy);
    setBreakdownFlagReader(async () => ({
      feature_p1_1b_enabled: false,
      feature_p1_1d_enabled: false,
    }));
    process.env.PREP_REPO = 'supabase';
    const ctx = { ...base, llm };
    const settle = vi.spyOn(kb, 'settleQuota');
    const create = (title: string) =>
      call(postCard, 'POST', { path: '/api/v1/job-cards', body: { jd_text: JD, title } });
    expect(breakdownCards(repo)).toBe(repo);
    expect(matchCards(repo)).toBe(repo);
    const created = await create('数据开发');
    expect(created.status).toBe(201);
    const id = created.body?.id as string;
    const partial = await runPrepPipeline(ctx, id, 'partial-1', repo);
    expect(partial).toMatchObject({
      id,
      phase: 'awaiting_retry',
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(settle).not.toHaveBeenCalled();
    expect(usage(kb)).toEqual({ used: 0, reserved: 1 });
    const viewed = await call(getCard, 'GET', {
      path: `/api/v1/job-cards/${id}`,
      params: { jobCardId: id },
    });
    expect(viewed.status).toBe(200);
    expect(viewed.body?.step_status).toEqual({
      breakdown: 'ok',
      match: 'failed',
      plan: 'skipped',
    });
    clearRateLimitMemory();
    mode = 'ok';
    const again = await create('成功卡');
    const okId = again.body?.id as string;
    const done = await runPrepPipeline(ctx, okId, 'ok-1', repo);
    expect(done).toMatchObject({
      id: okId,
      analyze_status: 'ready',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(usage(kb)).toEqual({ used: 1, reserved: 1 });

    clearRateLimitMemory();
    const third = await create('步骤一');
    const stepId = third.body?.id as string;
    const started = await call(postBreakdown, 'POST', {
      path: `/api/v1/job-cards/${stepId}/breakdown`,
      params: { jobCardId: stepId },
    });
    expect(started.status).toBe(202);
    expect((await repo.get(UID, stepId))?.step_status).toEqual({
      breakdown: 'ok',
      match: 'ok',
      plan: 'ok',
    });
    expect(decoy.rows.size).toBe(0);
    expect(settle).toHaveBeenCalledTimes(2);
    expect(usage(kb)).toEqual({ used: 2, reserved: 1 });
  });
});
