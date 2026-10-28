/** 步骤 1→2→3。步骤 2 失败跳过步骤 3；步骤 2 成功结算一次；步骤 3 不再动配额。 */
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
import { breakdownHold, setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { setMatchCards } from '@/server/prep/match-service';
import { retryPrepPipeline, runPrepPipeline } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { memCtx, UID } from '../kb/helpers';

const DAY = '2026-10-28';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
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
  phase: 'done',
  analyze_status: 'ready',
  step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
};
type Mode = 'ok' | 'step1' | 'step2' | 'step3';

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}
function scenes(provider: MockProvider) {
  return provider.calls.map((call) => call.scene);
}

function install() {
  const repo = new MemoryRepo();
  const jobCards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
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
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  return {
    repo,
    jobCards,
    provider,
    ctx,
    setMode(next: Mode) {
      mode = next;
    },
  };
}

function createCard(jobCards: MemoryJobCardRepo, snapshot?: Record<string, unknown>) {
  return jobCards.create({
    user_id: UID,
    title: '数据开发',
    jd_text: JD,
    ...(snapshot ? { config_snapshot: snapshot } : {}),
  });
}

describe('岗位解析流水线', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
  });

  it('AC-09-2 AC-09-40 三步成功只结算一次 jobprep_daily，②未开放时进度 100', async () => {
    const { repo, jobCards, provider, ctx } = install();
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const done = await runPrepPipeline(ctx, card.id);
    expect(scenes(provider)).toEqual(['job_analyze', 'job_match', 'job_plan']);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(done).toMatchObject({ ...ready, progress: 100 });
  });

  it('AC-09-2 ②开放后三步成功进度 50，仍只结算一次', async () => {
    const { repo, jobCards, ctx } = install();
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards, { feature_questions_enabled: true });
    const done = await runPrepPipeline(ctx, card.id);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(done).toMatchObject({ ...ready, progress: 50, questions_status: 'none' });
  });

  it('AC-09-40 步骤 2 失败时步骤 3 为 skipped 且不调用，analyze_status=partial，计 0 次', async () => {
    const { repo, jobCards, provider, ctx, setMode } = install();
    setMode('step2');
    const settle = vi.spyOn(repo, 'settleQuota');
    const release = vi.spyOn(repo, 'releaseQuota');
    const card = await createCard(jobCards);
    const out = await runPrepPipeline(ctx, card.id);
    expect(scenes(provider)).toEqual(['job_analyze', 'job_match']);
    expect(settle).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(out).toMatchObject({
      phase: 'awaiting_retry',
      analyze_status: 'partial',
      progress: 0,
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
  });

  it('AC-09-17b AC-09-40 步骤 3 失败已结算 1 次，重试成功或再失败不释放不再扣', async () => {
    const { repo, jobCards, ctx, setMode } = install();
    setMode('step3');
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const failed = await runPrepPipeline(ctx, card.id);
    expect(failed).toMatchObject({
      phase: 'awaiting_retry',
      analyze_status: 'partial',
      progress: 0,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);
    await breakdownHold(card.id)?.release();
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });

    const again = await retryPrepPipeline(ctx, card.id);
    expect(again).toMatchObject({
      analyze_status: 'partial',
      progress: 0,
      step_status: { plan: 'failed' },
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);

    setMode('ok');
    const recovered = await retryPrepPipeline(ctx, card.id);
    expect(recovered).toMatchObject({ ...ready, progress: 100 });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('AC-09-23 AC-09-40 重试步骤 2 成功后自动跑步骤 3 并结算一次，进度从 0 变为 100', async () => {
    const { repo, jobCards, provider, ctx, setMode } = install();
    setMode('step2');
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const partial = await runPrepPipeline(ctx, card.id);
    expect(partial).toMatchObject({ progress: 0, analyze_status: 'partial' });
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(scenes(provider)).toEqual(['job_analyze', 'job_match']);

    setMode('ok');
    const done = await retryPrepPipeline(ctx, card.id);
    expect(scenes(provider)).toEqual(['job_analyze', 'job_match', 'job_match', 'job_plan']);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(done).toMatchObject({ ...ready, progress: 100 });
  });

  it('AC-09-40 步骤 1 失败时不调用步骤 2 和 3，预留释放，计 0 次', async () => {
    const { repo, jobCards, provider, ctx, setMode } = install();
    setMode('step1');
    const settle = vi.spyOn(repo, 'settleQuota');
    const card = await createCard(jobCards);
    const failed = await runPrepPipeline(ctx, card.id);
    expect(scenes(provider)).toEqual(['job_analyze']);
    expect(settle).not.toHaveBeenCalled();
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(failed).toMatchObject({
      phase: 'failed',
      analyze_status: 'failed',
      step_status: { breakdown: 'failed', match: 'pending', plan: 'pending' },
    });
  });
});
