/** AC-G-18：受理写入 0002 的 config_snapshot。本轮只读快照，关闭项不生成，下一轮才用新配置。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { getJobCard, PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import {
  setBreakdownCards,
  setBreakdownCircuitReader,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { setMatchCards } from '@/server/prep/match-service';
import { runPrepPipeline, setPrepReservations } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { err, memCtx, UID } from '../kb/helpers';

const DAY = '2026-10-28';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const truth = {
  strengths: ['有离线数仓经验'],
  challenges: ['口径变化快'],
  advice: '先写清指标定义',
};
const strategy = [{ title: '口径', why: '易错', action: '去补笔记', follow_up: '怎么核对' }];
const good = {
  summary: '这个岗位要做离线数仓和指标口径。',
  skills: [
    { name: 'Hive', kind: 'hard', weight: 40 },
    { name: 'Spark', kind: 'hard', weight: 30 },
    { name: '沟通', kind: 'soft', weight: 30 },
  ],
  career_paths: [
    { track: 'tech_expert', desc: '深耕计算引擎' },
    { track: 'biz_expert', desc: '对齐指标口径' },
    { track: 'general', desc: '数据质量可迁移' },
  ],
  truth,
};
const matchOk = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const planOk = { checklist: [{ text: '补一条指标口径笔记' }], strategy };

type Live = { p1b: boolean; p1d: boolean; questions: boolean; jobprep: number };
type Mark = { limits: number; sections: number; questions: number };

function applyLive(repo: MemoryRepo, live: Live) {
  repo.featureP1bEnabled = live.p1b;
  repo.featureP1dEnabled = live.p1d;
  repo.featureQuestionsEnabled = live.questions;
  repo.quotaDefaults.jobprep_daily = live.jobprep;
}

function snapshotOf(live: Live) {
  return {
    feature_p1_1b_enabled: live.p1b,
    feature_p1_1d_enabled: live.p1d,
    feature_questions_enabled: live.questions,
    jobprep_daily: live.jobprep,
  };
}

function install(start: Live, midRun: Live) {
  const repo = new MemoryRepo();
  applyLive(repo, start);
  const jobCards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  const db = new PrepCardDb(jobCards);
  const box: { frozen: Record<string, unknown> | null; id: string | null; mark: Mark | null } = {
    frozen: null,
    id: null,
    mark: null,
  };
  let armed = true;
  const limitsSpy = vi.spyOn(repo, 'getQuotaLimits');
  const sectionsSpy = vi.spyOn(repo, 'getPrepSectionFlags');
  const questionsSpy = vi.spyOn(repo, 'getFeatureQuestionsEnabled');
  const settleSpy = vi.spyOn(repo, 'settleQuota');
  const provider = new MockProvider({
    reply: (req: ProviderRequest) => {
      if (armed && req.scene === 'job_analyze') {
        armed = false;
        const running = [...jobCards.rows.values()].find(
          (row) => row.step_status.breakdown === 'running',
        );
        box.id = running?.id ?? null;
        box.frozen = running?.config_snapshot ? structuredClone(running.config_snapshot) : null;
        box.mark = {
          limits: limitsSpy.mock.calls.length,
          sections: sectionsSpy.mock.calls.length,
          questions: questionsSpy.mock.calls.length,
        };
        applyLive(repo, midRun);
      }
      if (req.scene === 'job_analyze') return JSON.stringify(good);
      if (req.scene === 'job_match') return JSON.stringify(matchOk);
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
  const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
  setDeps({
    repo,
    clock: ctx.clock,
    embedder: ctx.embedder,
    llm,
    tokens: { verify: async () => UID },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCards(jobCards);
  setMatchCards(jobCards);
  setBreakdownFlagReader(null);
  setBreakdownCircuitReader(null);
  setPrepCardDb(db);
  return {
    repo,
    jobCards,
    db,
    ctx,
    provider,
    box,
    limitsSpy,
    sectionsSpy,
    questionsSpy,
    settleSpy,
  };
}

function createCard(jobCards: MemoryJobCardRepo, title: string) {
  return jobCards.create({ user_id: UID, title, jd_text: JD });
}

function settlesOf(spy: ReturnType<typeof install>['settleSpy']) {
  return spy.mock.calls.filter((call) => call[1] === 'jobprep_daily').map((call) => call[3]);
}

function expectNoLiveReads(env: ReturnType<typeof install>) {
  expect(env.box.mark).not.toBeNull();
  expect(env.limitsSpy.mock.calls.length).toBe(env.box.mark?.limits);
  expect(env.sectionsSpy.mock.calls.length).toBe(env.box.mark?.sections);
  expect(env.questionsSpy.mock.calls.length).toBe(env.box.mark?.questions);
}

function promptHas(provider: MockProvider, scene: 'job_analyze' | 'job_plan', needle: string) {
  const call = [...provider.calls].reverse().find((item) => item.scene === scene);
  const sys = call?.messages[0]?.content ?? '';
  const schema = JSON.stringify(call?.json_schema);
  return sys.includes(needle) || schema.includes(needle);
}

describe('AC-G-18 受理快照', () => {
  beforeEach(() => {
    setPrepReservations(null);
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
    setPrepCardDb(null);
    setDeps(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
    setPrepCardDb(null);
    setDeps(null);
    vi.restoreAllMocks();
  });

  it('AC-G-18 受理后中途打开 1b/1d/questions 并下调 jobprep_daily：本轮只读快照，关闭项不生成，结算仍用旧限额', async () => {
    const start: Live = { p1b: false, p1d: false, questions: false, jobprep: 10 };
    const env = install(start, { p1b: true, p1d: true, questions: true, jobprep: 1 });
    const card = await createCard(env.jobCards, '关闭项');
    const done = await runPrepPipeline(env.ctx, card.id);
    const row = await env.jobCards.get(UID, card.id);
    const viewed = await getJobCard(env.ctx, env.db, card.id);

    expect(env.box.frozen).toEqual(snapshotOf(start));
    expect(row?.config_snapshot).toEqual(env.box.frozen);
    expect(env.provider.calls.map((call) => call.scene)).toEqual([
      'job_analyze',
      'job_match',
      'job_plan',
    ]);
    expect(promptHas(env.provider, 'job_analyze', 'truth')).toBe(false);
    expect(promptHas(env.provider, 'job_analyze', '岗位真相局')).toBe(false);
    expect(promptHas(env.provider, 'job_plan', 'strategy')).toBe(false);
    expect(promptHas(env.provider, 'job_plan', '面试策略')).toBe(false);
    expect(row?.breakdown_json).not.toHaveProperty('truth');
    expect(row?.plan_json).not.toHaveProperty('strategy');
    expect(row?.questions_json).toBeNull();
    expect(row?.questions_status).toBe('none');
    expect(done).toMatchObject({ progress: 100, questions_status: 'none' });
    expect(done.breakdown).not.toHaveProperty('truth');
    expect(done.plan).not.toHaveProperty('strategy');
    expect(viewed.breakdown).not.toHaveProperty('truth');
    expect(viewed.plan).not.toHaveProperty('strategy');
    expect(viewed.questions).toBeNull();
    expect(settlesOf(env.settleSpy)).toEqual([10]);
    expect(env.repo.warns.get(`${UID}:${DAY}`) ?? []).not.toContain('jobprep_daily');
    expectNoLiveReads(env);
    expect(env.repo.featureP1bEnabled).toBe(true);
    expect(env.repo.quotaDefaults.jobprep_daily).toBe(1);
  });

  it('AC-G-18 受理后中途关闭开关并下调限额：本轮仍生成已开启的真相局和策略，进度按快照里的押题开关', async () => {
    const start: Live = { p1b: true, p1d: true, questions: true, jobprep: 10 };
    const env = install(start, { p1b: false, p1d: false, questions: false, jobprep: 2 });
    const card = await createCard(env.jobCards, '开启项');
    const done = await runPrepPipeline(env.ctx, card.id);
    const row = await env.jobCards.get(UID, card.id);
    const viewed = await getJobCard(env.ctx, env.db, card.id);

    expect(row?.config_snapshot).toEqual(snapshotOf(start));
    expect(env.box.frozen).toEqual(row?.config_snapshot);
    expect(promptHas(env.provider, 'job_analyze', '岗位真相局')).toBe(true);
    expect(promptHas(env.provider, 'job_plan', '面试策略')).toBe(true);
    expect(row?.breakdown_json).toMatchObject({ truth });
    expect(row?.plan_json).toMatchObject({ strategy });
    expect(row?.questions_json).toBeNull();
    expect(done).toMatchObject({ progress: 50, questions_status: 'none', breakdown: { truth } });
    expect(done.plan).toMatchObject({ strategy });
    expect(viewed.breakdown).toMatchObject({ truth });
    expect(viewed.plan).toMatchObject({ strategy });
    expect(viewed.progress).toBe(50);
    expect(settlesOf(env.settleSpy)).toEqual([10]);
    expect(env.repo.warns.get(`${UID}:${DAY}`) ?? []).not.toContain('jobprep_daily');
    expectNoLiveReads(env);
    expect(env.repo.featureQuestionsEnabled).toBe(false);
  });

  it('AC-G-18 下一轮新受理使用新开关和新 jobprep_daily，新限额用尽后 429 且不写快照', async () => {
    const start: Live = { p1b: false, p1d: true, questions: false, jobprep: 10 };
    const next: Live = { p1b: true, p1d: false, questions: true, jobprep: 2 };
    const env = install(start, next);
    const first = await createCard(env.jobCards, '本轮');
    const firstDone = await runPrepPipeline(env.ctx, first.id);
    expect(firstDone.breakdown).not.toHaveProperty('truth');
    expect(firstDone.plan).toMatchObject({ strategy });
    expect(firstDone.progress).toBe(100);
    expect((await env.jobCards.get(UID, first.id))?.config_snapshot).toEqual(snapshotOf(start));
    expect(settlesOf(env.settleSpy)).toEqual([10]);
    expectNoLiveReads(env);

    const second = await createCard(env.jobCards, '下一轮');
    const secondDone = await runPrepPipeline(env.ctx, second.id);
    expect((await env.jobCards.get(UID, second.id))?.config_snapshot).toEqual(snapshotOf(next));
    expect((await env.jobCards.get(UID, first.id))?.config_snapshot).toEqual(snapshotOf(start));
    expect(secondDone.breakdown).toMatchObject({ truth });
    expect(secondDone.plan).not.toHaveProperty('strategy');
    expect(secondDone.progress).toBe(50);
    expect(promptHas(env.provider, 'job_analyze', '岗位真相局')).toBe(true);
    expect(promptHas(env.provider, 'job_plan', '面试策略')).toBe(false);
    expect(settlesOf(env.settleSpy)).toEqual([10, 2]);
    expect(env.repo.warns.get(`${UID}:${DAY}`)).toContain('jobprep_daily');

    clearRateLimitMemory();
    const calls = env.provider.calls.length;
    const third = await createCard(env.jobCards, '超额');
    expect(await err(runPrepPipeline(env.ctx, third.id))).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { key: 'jobprep_daily', limit: 2, remaining: 0 },
    });
    expect((await env.jobCards.get(UID, third.id))?.config_snapshot).toBeNull();
    expect((await env.jobCards.get(UID, third.id))?.step_status.breakdown).toBe('pending');
    expect(env.provider.calls.length).toBe(calls);
    expect(settlesOf(env.settleSpy)).toEqual([10, 2]);
  });

  it('AC-G-18 同一卡重新生成是新受理：中途改配置不改本轮快照结构，下一轮才生成新打开的段', async () => {
    const start: Live = { p1b: false, p1d: false, questions: false, jobprep: 10 };
    const next: Live = { p1b: true, p1d: true, questions: false, jobprep: 4 };
    const env = install(start, next);
    const card = await createCard(env.jobCards, '重新生成');
    const first = await runPrepPipeline(env.ctx, card.id);
    const keys = Object.keys(env.box.frozen ?? {}).sort();
    expect(keys).toEqual([
      'feature_p1_1b_enabled',
      'feature_p1_1d_enabled',
      'feature_questions_enabled',
      'jobprep_daily',
    ]);
    expect((await env.jobCards.get(UID, card.id))?.config_snapshot).toEqual(env.box.frozen);
    expect(first.breakdown).not.toHaveProperty('truth');
    expect(first.plan).not.toHaveProperty('strategy');
    expect((await getJobCard(env.ctx, env.db, card.id)).breakdown).not.toHaveProperty('truth');

    const again = await runPrepPipeline(env.ctx, card.id);
    expect((await env.jobCards.get(UID, card.id))?.config_snapshot).toEqual(snapshotOf(next));
    expect(again.breakdown).toMatchObject({ truth });
    expect(again.plan).toMatchObject({ strategy });
    expect((await getJobCard(env.ctx, env.db, card.id)).plan).toMatchObject({ strategy });
    expect(settlesOf(env.settleSpy)).toEqual([10, 4]);
    expect(env.provider.calls.map((call) => call.scene)).toEqual([
      'job_analyze',
      'job_match',
      'job_plan',
      'job_analyze',
      'job_match',
      'job_plan',
    ]);
  });
});
