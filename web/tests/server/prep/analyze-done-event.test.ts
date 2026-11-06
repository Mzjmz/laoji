/** AC-09-2 / AC-09-13：整轮解析成功才写 jd_analyze_done。 */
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
import { setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import {
  releaseExpiredPrepReservations,
  runPrepPipeline,
  setPrepReservations,
} from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { clearRetryLedger, retryJobCard } from '@/server/prep/retry';
import { prepReservation } from '@/server/prep/reservation';
import { memCtx, UID } from '../kb/helpers';

const DAY = '2026-10-28';
const JD_MARK = 'JD原文甲乙丙丁戊己庚辛';
const RESUME_MARK = '简历原文甲乙丙丁戊己庚辛';
const INTRO_MARK = '自述原文甲乙丙丁戊己庚辛';
const JD = `${JD_MARK}${'岗'.repeat(40)}`;
const ORIGIN = Date.parse('2026-10-28T02:00:00.000Z');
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
const ready = {
  analyze_status: 'ready',
  step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
};
type Mode = 'ok' | 'step1' | 'step2' | 'step3';

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function doneEvents(repo: MemoryRepo, jobCardId?: string) {
  return repo.events.filter(
    (event) =>
      event.name === 'jd_analyze_done' &&
      (jobCardId == null || event.props.job_card_id === jobCardId),
  );
}

function assertNoOriginal(repo: MemoryRepo) {
  const blob = JSON.stringify(repo.events);
  expect(blob).not.toContain(JD_MARK);
  expect(blob).not.toContain(RESUME_MARK);
  expect(blob).not.toContain(INTRO_MARK);
}

function install(opts?: {
  clock?: { now: () => Date };
  onMatch?: (jobCardId: string) => Promise<void>;
}) {
  const repo = new MemoryRepo();
  // 与线上 retryJobCard 同一份 PrepCardDb。重试不读 setBreakdownCards 的私有库。
  const jobCards = prepCardDb().repo;
  let mode: Mode = 'ok';
  const provider = new MockProvider({
    reply: (req: ProviderRequest) => {
      if (req.scene === 'job_analyze') {
        return JSON.stringify(mode === 'step1' ? { summary: '只有一段' } : good);
      }
      if (req.scene === 'job_match') return JSON.stringify(mode === 'step2' ? {} : matchOk);
      return JSON.stringify(mode === 'step3' ? {} : planOk);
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
    async chat(req) {
      if (opts?.onMatch && req.scene === 'job_match' && req.job_card_id) {
        await opts.onMatch(req.job_card_id);
      }
      return gw.chat(req);
    },
    async *stream() {
      throw new Error('unused');
    },
  };
  const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
  if (opts?.clock) ctx.clock = opts.clock;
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
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  return {
    repo,
    jobCards,
    ctx,
    setMode(next: Mode) {
      mode = next;
    },
  };
}

function createCard(jobCards: MemoryJobCardRepo) {
  return jobCards.create({
    user_id: UID,
    title: '数据开发',
    jd_text: JD,
    resume_file_id: '33333333-3333-4333-8333-333333333333',
    resume_snapshot: RESUME_MARK,
    self_intro: INTRO_MARK,
  });
}

describe('jd_analyze_done', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
    setPrepReservations(null);
    setPrepCardDb(null);
    clearRetryLedger();
  });
  afterEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
    setPrepReservations(null);
    setPrepCardDb(null);
    clearRetryLedger();
  });

  it('AC-09-2 AC-09-13 三步成功恰 1 条，重放不重复，再跑一整轮再记一条', async () => {
    let nowMs = ORIGIN;
    const { repo, jobCards, ctx } = install({
      clock: {
        now: () => new Date(nowMs),
      },
    });
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const llm = ctx.llm.chat.bind(ctx.llm);
    ctx.llm.chat = async (req) => {
      if (req.scene === 'job_plan') nowMs += 2500;
      return llm(req);
    };
    const done = await runPrepPipeline(ctx, card.id, 'round-1');
    expect(done).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toEqual([
      expect.objectContaining({
        name: 'jd_analyze_done',
        props: { job_card_id: card.id, duration_ms: 2500, skill_count: 3 },
      }),
    ]);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);
    assertNoOriginal(repo);

    const replay = await runPrepPipeline(ctx, card.id, 'round-1');
    expect(replay).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);

    const again = await runPrepPipeline(ctx, card.id, 'round-2');
    expect(again).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toHaveLength(2);
    expect(doneEvents(repo, card.id)[1]?.props).toEqual({
      job_card_id: card.id,
      duration_ms: 2500,
      skill_count: 3,
    });
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(2);
    assertNoOriginal(repo);
  });

  it('AC-09-2 失败、partial 不记成功', async () => {
    const { repo, jobCards, ctx, setMode } = install();
    setMode('step1');
    const failed = await createCard(jobCards);
    const step1 = await runPrepPipeline(ctx, failed.id, 'fail-1');
    expect(step1.analyze_status).toBe('failed');
    expect(doneEvents(repo, failed.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });

    clearRateLimitMemory();
    setMode('step2');
    const partial = await createCard(jobCards);
    const step2 = await runPrepPipeline(ctx, partial.id, 'fail-2');
    expect(step2).toMatchObject({
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(doneEvents(repo, partial.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });

    clearRateLimitMemory();
    setMode('step3');
    const plan = await createCard(jobCards);
    const step3 = await runPrepPipeline(ctx, plan.id, 'fail-3');
    expect(step3).toMatchObject({
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
    });
    expect(doneEvents(repo, plan.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 1 });
    assertNoOriginal(repo);
  });

  it('AC-09-2 partial 经失败步重试补齐后记 1 条，且不重复扣次', async () => {
    const { repo, jobCards, ctx, setMode } = install();
    const settle = vi.spyOn(repo, 'settleQuota');
    setMode('step2');
    const matchCard = await createCard(jobCards);
    await runPrepPipeline(ctx, matchCard.id, 'retry-match');
    expect(doneEvents(repo, matchCard.id)).toHaveLength(0);
    setMode('ok');
    const matched = await retryJobCard(ctx, matchCard.id);
    expect(matched).toMatchObject(ready);
    expect(doneEvents(repo, matchCard.id)).toHaveLength(1);
    expect(doneEvents(repo, matchCard.id)[0]?.props).toMatchObject({
      job_card_id: matchCard.id,
      skill_count: 3,
    });
    expect(Number(doneEvents(repo, matchCard.id)[0]?.props.duration_ms)).toBeGreaterThanOrEqual(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);

    clearRateLimitMemory();
    setMode('step3');
    const planCard = await createCard(jobCards);
    await runPrepPipeline(ctx, planCard.id, 'retry-plan');
    expect(doneEvents(repo, planCard.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    setMode('ok');
    const planned = await retryJobCard(ctx, planCard.id);
    expect(planned).toMatchObject(ready);
    expect(doneEvents(repo, planCard.id)).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(2);
    assertNoOriginal(repo);
  });

  it('AC-09-2 同一重试再次请求不重复记录 jd_analyze_done', async () => {
    let nowMs = ORIGIN;
    const { repo, jobCards, ctx, setMode } = install({
      clock: { now: () => new Date(nowMs) },
    });
    const settle = vi.spyOn(repo, 'settleQuota');
    setMode('step2');
    const card = await createCard(jobCards);
    await runPrepPipeline(ctx, card.id, 'retry-replay');
    expect(doneEvents(repo, card.id)).toHaveLength(0);
    setMode('ok');
    const llm = ctx.llm.chat.bind(ctx.llm);
    ctx.llm.chat = async (req) => {
      if (req.scene === 'job_plan') nowMs += 1800;
      return llm(req);
    };
    const matched = await retryJobCard(ctx, card.id);
    expect(matched).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toEqual([
      expect.objectContaining({
        name: 'jd_analyze_done',
        props: { job_card_id: card.id, duration_ms: 1800, skill_count: 3 },
      }),
    ]);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);

    await expect(retryJobCard(ctx, card.id)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'not_partial' },
    });
    expect(doneEvents(repo, card.id)).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);
    assertNoOriginal(repo);
  });

  it('AC-09-2 迟到丢弃不记成功', async () => {
    const { repo, jobCards, ctx } = install({
      onMatch: async (jobCardId) => {
        const lease = prepReservation(jobCardId);
        if (!lease) return;
        await releaseExpiredPrepReservations(new Date(lease.expiresAt));
      },
    });
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const out = await runPrepPipeline(ctx, card.id, 'late-1');
    expect(out.analyze_status).not.toBe('ready');
    expect(doneEvents(repo, card.id)).toHaveLength(0);
    expect(repo.events.some((event) => event.name === 'late_result_discarded')).toBe(true);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(settle).not.toHaveBeenCalled();
    assertNoOriginal(repo);
  });

  it('AC-09-2 事件写失败不丢结果，也不重复扣次', async () => {
    const { repo, jobCards, ctx } = install();
    const settle = vi.spyOn(repo, 'settleQuota');
    const insert = repo.insertEvents.bind(repo);
    const spy = vi.spyOn(repo, 'insertEvents').mockImplementation(async (rows) => {
      if (rows.some((row) => row.name === 'jd_analyze_done')) throw new Error('event store down');
      await insert(rows);
    });
    const card = await createCard(jobCards);
    const done = await runPrepPipeline(ctx, card.id, 'write-fail');
    expect(done).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);

    const replay = await runPrepPipeline(ctx, card.id, 'write-fail');
    expect(replay).toMatchObject(ready);
    expect(doneEvents(repo, card.id)).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
