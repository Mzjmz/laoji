/**
 * 真库：prep/retry.ts 的失败步次数，经 SupabaseJobCardRepo。
 * 次数在 event.jd_analyze_step_retry。成功后是否清零与内存实现对照。
 * 没有本机 URL 时 gate() 跳过。只删除本次用户的事件行。不出网。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import {
  composeRepo,
  resetConfigCache,
  SupabaseCoreRepo,
  SupabaseEntriesRepo,
} from '@/server/kb/repo/supabase';
import type { Repo } from '@/server/kb/repo/types';
import { setBreakdownCards, setBreakdownCircuitReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setPrepDeps } from '@/server/prep/deps';
import { HttpError } from '@/server/http/respond';
import { setMatchCards } from '@/server/prep/match-service';
import { clearPrepReservations } from '@/server/prep/reservation';
import { SupabasePrepReservationRepo } from '@/server/prep/reservation-supabase';
import type { JobCardRepo } from '@/server/prep/repo/types';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import { clearRetryLedger, retryJobCard } from '@/server/prep/retry';
import { gate, withUsers, type LocalDb } from './local';

const opened = gate();
const PREP_REPO_WAS = process.env.PREP_REPO;
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const PLAN_OK = JSON.stringify({ checklist: [{ text: '补一条指标口径笔记' }] });
const MATCH_OK = JSON.stringify({
  skills: ['Hive', 'Spark', '沟通'].map((name) => ({ name, level: 'gap', evidence: [] })),
});
type Mode = 'bad' | 'ok';
type Kept = { afterFail: number; afterSuccess: number; afterClear: number };
type Kind = 'plan' | 'match';

function dayWindow(at: Date) {
  const until = shanghaiDayEnd(shanghaiDate(at));
  return { since: new Date(Date.parse(until) - 86_400_000).toISOString(), until };
}

function scripted(mode: { plan: Mode; match: Mode }, calls: { n: number }): Llm {
  return {
    async chat(req) {
      calls.n += 1;
      if (req.scene !== 'job_plan' && req.scene !== 'job_match') throw new Error('unused scene');
      const bad =
        (req.scene === 'job_plan' && mode.plan === 'bad') ||
        (req.scene === 'job_match' && mode.match === 'bad');
      return {
        content: bad ? '{}' : req.scene === 'job_match' ? MATCH_OK : PLAN_OK,
        model: 'grok-4.3',
        attempts: 1,
        usage: ZERO,
        cost_usd: 0,
      };
    },
    async *stream() {
      throw new Error('unused');
    },
  };
}

function makeCtx(repo: Repo, userId: string, llm: Llm, at: Date): Ctx {
  return {
    repo,
    userId,
    clock: { now: () => new Date(at.getTime()) },
    embedder: new MockEmbedder(),
    llm,
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  };
}

function resetPrep(supabase = false): void {
  if (supabase) process.env.PREP_REPO = 'supabase';
  else if (PREP_REPO_WAS === undefined) delete process.env.PREP_REPO;
  else process.env.PREP_REPO = PREP_REPO_WAS;
  SupabasePrepReservationRepo.bound = null;
  clearRetryLedger();
  clearPrepReservations();
  setPrepCardDb(null);
  setPrepDeps(null);
  setMatchCards(null);
  setBreakdownCircuitReader(null);
  setBreakdownCards(null);
}

function httpOf(error: unknown) {
  if (!(error instanceof HttpError)) return { code: '', status: 0, scope: undefined };
  return { code: error.code, status: error.status, scope: error.details?.scope };
}

function kbOf(client: SupabaseClient, admin: SupabaseClient, at: Date) {
  const now = () => at.getTime();
  return composeRepo(
    new SupabaseEntriesRepo(client, admin, now),
    new SupabaseCoreRepo(client, admin, now),
  );
}

async function seed(repo: JobCardRepo, userId: string, kind: Kind): Promise<string> {
  const created = await repo.create({
    user_id: userId,
    title: '数据开发',
    company: '老己',
    jd_text: JD,
  });
  const broke = await repo.applyBreakdown(userId, created.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills: SKILLS },
    last_error: null,
  });
  if (!broke) throw new Error('breakdown');
  const failed = kind === 'match';
  const matched = await repo.applyMatch(userId, created.id, {
    step_status: {
      breakdown: 'ok',
      match: failed ? 'failed' : 'ok',
      plan: failed ? 'skipped' : 'pending',
    },
    match_json: failed ? null : { skills: [{ name: 'Hive', level: 'gap' }], basis: 'none' },
    match_score: null,
    match_basis: failed ? null : 'none',
    confidence: null,
    last_error: failed ? 'prep.failed' : null,
  });
  if (!matched) throw new Error('match');
  if (failed) {
    if (matched.analyze_status !== 'partial') throw new Error('match');
    return created.id;
  }
  const planned = await repo.applyPlan(userId, created.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
    plan_json: null,
    last_error: 'prep.failed',
    progress: 0,
  });
  if (!planned || planned.analyze_status !== 'partial') throw new Error('plan');
  return created.id;
}

async function stepsOf(
  admin: SupabaseClient,
  userId: string,
  since: string,
  until: string,
  jobCardId?: string,
): Promise<string[]> {
  let query = admin
    .from('event')
    .select('props')
    .eq('user_id', userId)
    .eq('name', 'jd_analyze_step_retry')
    .gte('created_at', since)
    .lt('created_at', until)
    .order('id');
  if (jobCardId) query = query.contains('props', { job_card_id: jobCardId });
  const read = await query;
  if (read.error) throw new Error(`event read ${read.error.code ?? 'unknown'}`);
  return (read.data ?? []).map((row) => {
    const step = (row.props as { step?: unknown }).step;
    return typeof step === 'string' ? step : '';
  });
}

async function configuredLimit(admin: SupabaseClient, key: string): Promise<number> {
  const row = await admin.from('system_config').select('value').eq('key', key).maybeSingle();
  if (row.error) throw new Error(`config ${row.error.code ?? 'unknown'}`);
  const value = (row.data as { value?: unknown } | null)?.value;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 12) throw new Error(`limit ${key}`);
  return n;
}

async function wipe(admin: SupabaseClient, userId: string) {
  const wiped = await admin.from('event').delete().eq('user_id', userId);
  if (wiped.error) throw new Error(`event delete ${wiped.error.code ?? 'unknown'}`);
}

/** 失败一次再成功。内存把次数留在事件上，clearRetryLedger 不清这些行。 */
async function memoryKept(at: Date): Promise<Kept> {
  resetPrep();
  delete process.env.PREP_REPO;
  const mode = { plan: 'bad' as Mode, match: 'bad' as Mode };
  const { since, until } = dayWindow(at);
  const userId = crypto.randomUUID();
  const kb = new MemoryRepo();
  const ctx = makeCtx(kb, userId, scripted(mode, { n: 0 }), at);
  const id = await seed(prepCardDb().repo, userId, 'plan');
  const count = () => kb.countJdAnalyzeStepRetries(userId, since, until, id);
  await retryJobCard(ctx, id);
  const afterFail = await count();
  mode.plan = 'ok';
  await retryJobCard(ctx, id);
  const afterSuccess = await count();
  clearRetryLedger();
  return { afterFail, afterSuccess, afterClear: await count() };
}

describe('岗位准备重试计数真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });
  afterEach(() => {
    resetPrep();
  });

  it('每步计数落库递增，成功后与内存实现一致，到上限返回 RETRY_LIMIT', async () => {
    const at = new Date();
    const { since, until } = dayWindow(at);
    const memory = await memoryKept(at);
    expect(memory.afterSuccess).toBe(memory.afterFail + 1);
    expect(memory.afterClear).toBe(memory.afterSuccess);
    await withUsers(db, async ({ admin, a }) => {
      try {
        resetConfigCache();
        resetPrep(true);
        const cardLimit = await configuredLimit(admin, 'job_step_retry_daily');
        const userLimit = await configuredLimit(admin, 'job_step_retry_user_daily');
        expect(cardLimit).toBeLessThanOrEqual(userLimit);
        const repo = new SupabaseJobCardRepo(a.client);
        const kb = kbOf(a.client, admin, at);
        const calls = { n: 0 };
        const mode = { plan: 'bad' as Mode, match: 'bad' as Mode };
        const ctx = makeCtx(kb, a.id, scripted(mode, calls), at);
        const steps = (id?: string) => stepsOf(admin, a.id, since, until, id);

        const matchId = await seed(repo, a.id, 'match');
        await retryJobCard(ctx, matchId, { repo });
        await retryJobCard(ctx, matchId, { repo });
        expect(calls.n).toBe(2);
        expect(await steps(matchId)).toEqual(['match', 'match']);
        expect(await kb.countJdAnalyzeStepRetries(a.id, since, until, matchId)).toBe(2);
        const partial = await repo.get(a.id, matchId);
        expect(partial?.analyze_status).toBe('partial');
        expect(partial?.step_status.match).toBe('failed');

        const planId = await seed(repo, a.id, 'plan');
        await retryJobCard(ctx, planId, { repo });
        mode.plan = 'ok';
        await retryJobCard(ctx, planId, { repo });
        clearRetryLedger();
        const kept: Kept = {
          afterFail: 1,
          afterSuccess: (await steps(planId)).length,
          afterClear: (await steps(planId)).length,
        };
        expect(kept).toEqual(memory);
        expect(await steps(planId)).toEqual(['plan', 'plan']);
        const ready = await repo.get(a.id, planId);
        expect(ready?.analyze_status).toBe('ready');
        expect(ready?.step_status).toMatchObject({ match: 'ok', plan: 'ok' });

        expect((await steps()).length + cardLimit).toBeLessThanOrEqual(userLimit);
        const limited = await seed(repo, a.id, 'plan');
        mode.plan = 'bad';
        const beforeDeny = calls.n;
        for (let i = 0; i < cardLimit; i += 1) {
          await retryJobCard(ctx, limited, { repo });
          expect((await steps(limited)).length).toBe(i + 1);
        }
        const denied = await retryJobCard(ctx, limited, { repo }).then(
          () => null,
          (error: unknown) => error,
        );
        expect(httpOf(denied)).toEqual({ code: 'RETRY_LIMIT', status: 429, scope: 'card' });
        expect(calls.n).toBe(beforeDeny + cardLimit);
        expect(await steps(limited)).toHaveLength(cardLimit);

        if (userLimit > cardLimit) {
          let guard = 0;
          let userDenied: unknown = null;
          while (userDenied === null && guard < userLimit + 2) {
            const extra = await seed(repo, a.id, 'plan');
            for (let i = 0; i < cardLimit && userDenied === null; i += 1) {
              const before = calls.n;
              userDenied = await retryJobCard(ctx, extra, { repo }).then(
                () => null,
                (error: unknown) => error,
              );
              expect(calls.n).toBe(userDenied === null ? before + 1 : before);
              guard += 1;
            }
          }
          expect(httpOf(userDenied)).toEqual({ code: 'RETRY_LIMIT', status: 429, scope: 'user' });
          expect(await steps()).toHaveLength(userLimit);
        }
      } finally {
        await wipe(admin, a.id);
      }
    });
  }, 180_000);

  it('两个仓库实例并发重试同一张卡只成功一次', async () => {
    const at = new Date();
    const { since, until } = dayWindow(at);
    await withUsers(db, async ({ admin, a }) => {
      try {
        resetPrep(true);
        const repoA = new SupabaseJobCardRepo(a.client);
        const session = await a.client.auth.getSession();
        const access = session.data.session?.access_token;
        const refresh = session.data.session?.refresh_token;
        if (!access || !refresh) throw new Error('session');
        const other = createClient(db.url, db.anon, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const signed = await other.auth.setSession({
          access_token: access,
          refresh_token: refresh,
        });
        if (signed.error || !signed.data.session) {
          throw new Error(`session ${signed.error?.code ?? 'missing'}`);
        }
        const repoB = new SupabaseJobCardRepo(other);
        let release = () => {};
        const hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        let plans = 0;
        let entered = () => {};
        const openedPlan = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const llm: Llm = {
          async chat() {
            plans += 1;
            if (plans === 1) {
              entered();
              await hold;
            }
            return { content: PLAN_OK, model: 'grok-4.3', attempts: 1, usage: ZERO, cost_usd: 0 };
          },
          async *stream() {
            throw new Error('unused');
          },
        };
        const ctx = makeCtx(kbOf(a.client, admin, at), a.id, llm, at);
        const id = await seed(repoA, a.id, 'plan');
        const wrap = (repo: JobCardRepo) =>
          retryJobCard(ctx, id, { repo }).then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        const left = wrap(repoA);
        const right = wrap(repoB);
        await openedPlan;
        const early = await Promise.race([left, right]);
        expect(early.ok).toBe(false);
        if (!early.ok) {
          expect(httpOf(early.error)).toEqual({
            code: 'TASK_IN_PROGRESS',
            status: 409,
            scope: undefined,
          });
        }
        release();
        const both = await Promise.all([left, right]);
        expect(both.filter((item) => item.ok)).toHaveLength(1);
        expect(plans).toBe(1);
        expect(await stepsOf(admin, a.id, since, until, id)).toEqual(['plan']);
        const row = await repoA.get(a.id, id);
        expect(row?.step_status.plan).toBe('ok');
        expect(row?.analyze_status).toBe('ready');
      } finally {
        await wipe(admin, a.id);
      }
    });
  }, 60_000);
});
