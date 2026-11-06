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
import {
  admitPrepGenerate,
  MemoryPrepReservationRepo,
  prepIdemKey,
  retryPrepPipeline,
  runPrepPipeline,
  setPrepReservations,
  type PrepReservation,
} from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { guardResumeForModel } from '@/server/resume/pre-model-guard';
import { err, memCtx, UID } from '../kb/helpers';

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
    setPrepReservations(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setMatchCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
    setPrepReservations(null);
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

  it('AC-09-51 已有 reserved 且 phase=running 时再次生成 409，不加次、不调模型', async () => {
    const { repo, jobCards, provider, ctx } = install();
    const book = new MemoryPrepReservationRepo();
    setPrepReservations(book);
    const card = await createCard(jobCards);
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    book.insert({
      id: 'r-running',
      user_id: UID,
      job_card_id: card.id,
      kind: 'jobprep_daily',
      task_id: 't1',
      idem_key: prepIdemKey('jobprep_daily', card.id, 't1'),
      status: 'reserved',
      phase: 'running',
      quota_date: DAY,
      release_reason: null,
    });
    const hit = await err(runPrepPipeline(ctx, card.id, 't2'));
    expect(hit).toEqual({
      code: 'TASK_IN_PROGRESS',
      status: 409,
      details: { phase: 'running' },
    });
    expect(scenes(provider)).toEqual([]);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
    expect(book.rows.map((row) => row.task_id)).toEqual(['t1']);
  });

  it('AC-09-53(a) awaiting_retry 走 quota_regenerate，不是 409，used 不变且 reserved 净变化 0', async () => {
    const { repo, jobCards, provider, ctx, setMode } = install();
    const book = new MemoryPrepReservationRepo();
    setPrepReservations(book);
    setMode('step2');
    const card = await createCard(jobCards);
    await runPrepPipeline(ctx, card.id, 't1');
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(book.findActive('jobprep_daily', card.id)).toMatchObject({
      phase: 'awaiting_retry',
      task_id: 't1',
    });

    await runPrepPipeline(ctx, card.id, 't2');
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
    expect(book.rows.find((row) => row.task_id === 't1')).toMatchObject({
      status: 'released',
      release_reason: 'user_regenerate',
    });
    const created = book.rows.find((row) => row.task_id === 't2');
    expect(created).toMatchObject({ status: 'reserved', task_id: 't2' });
    expect(created?.id).not.toBe(book.rows.find((row) => row.task_id === 't1')?.id);
    expect(scenes(provider).filter((scene) => scene === 'job_analyze')).toHaveLength(2);
  });

  it('AC-09-51 相同 idem_key 返回同一条预留，不加次', async () => {
    const book = new MemoryPrepReservationRepo();
    const input = {
      userId: UID,
      jobCardId: 'card-1',
      kind: 'jobprep_daily' as const,
      taskId: 'same',
      quotaDate: DAY,
      limit: 10,
    };
    const first = await admitPrepGenerate(book, input);
    const second = await admitPrepGenerate(book, input);
    expect(second.reused).toBe(true);
    expect(second.reservation.id).toBe(first.reservation.id);
    expect(book.rows).toHaveLength(1);
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
  });

  it('AC-09-51 同卡 questions_daily 不挡住 jobprep；第二条 reserved 撞上 0002 部分唯一索引', async () => {
    const book = new MemoryPrepReservationRepo();
    const card = 'card-1';
    book.insert({
      id: 'q1',
      user_id: UID,
      job_card_id: card,
      kind: 'questions_daily',
      task_id: 'q',
      idem_key: prepIdemKey('questions_daily', card, 'q'),
      status: 'reserved',
      phase: 'running',
      quota_date: DAY,
      release_reason: null,
    });
    const job = await admitPrepGenerate(book, {
      userId: UID,
      jobCardId: card,
      kind: 'jobprep_daily',
      taskId: 'j1',
      quotaDate: DAY,
      limit: 10,
    });
    expect(book.findActive('questions_daily', card)?.id).toBe('q1');
    expect(book.findActive('jobprep_daily', card)?.id).toBe(job.reservation.id);
    const duplicate: PrepReservation = {
      ...job.reservation,
      id: 'j2',
      task_id: 'j2',
      idem_key: prepIdemKey('jobprep_daily', card, 'j2'),
    };
    expect(() => book.insert(duplicate)).toThrow('quota_reservation_active_uq');
    expect(() => book.insert({ ...job.reservation, id: 'copy' })).toThrow(
      'quota_reservation_idem_key_key',
    );
    book.insert({ ...duplicate, id: 's1', task_id: 's1', status: 'settled', idem_key: 's1' });
    book.insert({ ...duplicate, id: 's2', task_id: 's2', status: 'settled', idem_key: 's2' });
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 2, reserved: 1 });
  });

  it('AC-09-27 AC-09-32 redact failed 与 residual 命中按无简历计 1 次，载荷无简历原文，与成功路径同样 settle 一次', async () => {
    const phone = '13812345678';
    const failedText = '失败简历原文标记句。熟悉 Hive 九年。';
    const leakedText = `残留简历原文标记句。电话 ${phone}`;
    const { repo, jobCards, provider, ctx } = install();
    const book = new MemoryPrepReservationRepo();
    setPrepReservations(book);
    const settle = vi.spyOn(repo, 'settleQuota');
    const sentSince = (from: number) =>
      provider.calls
        .slice(from)
        .flatMap((call) => call.messages.map((message) => message.content))
        .join('\n');

    const clean = await createCard(jobCards);
    const cleanDone = await runPrepPipeline(ctx, clean.id, 'clean');
    expect(cleanDone).toMatchObject({ ...ready, progress: 100 });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: 1, reserved: 0 });

    const cases = [
      {
        taskId: 'failed',
        snapshot: failedText,
        redact_status: 'failed' as const,
        redact_fail_reason: 'model_error' as const,
        reason: 'model_error' as const,
      },
      {
        taskId: 'residual',
        snapshot: leakedText,
        redact_status: 'ok' as const,
        redact_fail_reason: null,
        reason: 'strong_rule_hit' as const,
      },
    ];
    for (const [index, item] of cases.entries()) {
      // 每用户每分钟 2 次。第三条生成前清掉内存频控，只比较结算，不测频控。
      if (index > 0) clearRateLimitMemory();
      const decision = guardResumeForModel({
        jdText: JD,
        resume: {
          snapshot: item.snapshot,
          redactStatus: item.redact_status,
          redactFailReason: item.redact_fail_reason,
          parseStatus: 'done',
        },
      });
      expect(decision).toMatchObject({
        ok: true,
        count: 1,
        analyzeAs: 'no-resume',
        resumeText: null,
        dropped: true,
        reason: item.reason,
      });
      const from = provider.calls.length;
      const card = await jobCards.create({
        user_id: UID,
        title: '数据开发',
        jd_text: JD,
        resume_file_id: crypto.randomUUID(),
        resume_snapshot: item.snapshot,
        redact_status: item.redact_status,
        redact_fail_reason: item.redact_fail_reason,
      });
      const done = await runPrepPipeline(ctx, card.id, item.taskId);
      const n = index + 2;
      expect(done).toMatchObject({ ...ready, progress: 100, match_basis: 'none' });
      const sent = sentSince(from);
      expect(sent).not.toContain(item.snapshot);
      expect(sent).not.toContain(phone);
      expect(sent).not.toContain('<resume');
      expect(settle).toHaveBeenCalledTimes(n);
      expect(usage(repo)).toEqual({ used: n, reserved: 0 });
      expect(book.tally(UID, DAY, 'jobprep_daily')).toEqual({ used: n, reserved: 0 });
      expect(book.rows.filter((row) => row.status === 'settled')).toHaveLength(n);
    }
  });
});
