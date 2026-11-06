/** AC-09-49：结算与过期清理互斥；迟到结果不写卡、不结算。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setDeps } from '@/server/kb/context';
import { filterEventProps } from '@/server/kb/events/whitelist';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { holdQuota } from '@/server/kb/services/quota-hold';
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
import { setMatchCards } from '@/server/prep/match-service';
import { releaseExpiredPrepReservations, runPrepPipeline } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import {
  clearPrepReservations,
  commitPrepStep,
  notePrepStep2Failed,
  openPrepReservation,
  prepReservation,
  releaseExpiredPrepReservation,
  rotatePrepReservation,
  settlePrepReservation,
} from '@/server/prep/reservation';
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

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function reserved(repo: MemoryRepo, jobCardId: string) {
  const ctx = memCtx(repo);
  const hold = await holdQuota(ctx, 'jobprep_daily');
  const now = ctx.clock.now().getTime();
  const opened = openPrepReservation({
    jobCardId,
    userId: UID,
    acceptedAt: ctx.clock.now(),
  });
  return { ctx, now, opened, hold };
}

describe('AC-09-49 预留围栏', () => {
  beforeEach(() => {
    clearPrepReservations();
    clearRateLimitMemory();
  });
  afterEach(() => {
    clearPrepReservations();
    clearRateLimitMemory();
  });

  it('AC-09-49 结算先于过期清理：只结算一次，清理返回 0', async () => {
    const repo = new MemoryRepo();
    const { now, opened, hold } = await reserved(repo, 'card-settle-first');
    const settled = await settlePrepReservation(opened.jobCardId, opened.leaseToken, now, () =>
      hold.settle().then(() => undefined),
    );
    const cleaned = await releaseExpiredPrepReservations(new Date(now + 60 * 60 * 1000));
    expect(settled).toBe(true);
    expect(cleaned).toBe(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(prepReservation('card-settle-first')?.status).toBe('settled');
    expect(
      await settlePrepReservation(opened.jobCardId, opened.leaseToken, now, () =>
        hold.settle().then(() => undefined),
      ),
    ).toBe(false);
  });

  it('AC-09-49 清理先于结算：结算返回 false，迟到写入不落结果且 used 不变', async () => {
    const repo = new MemoryRepo();
    const { opened, hold } = await reserved(repo, 'card-clean-first');
    const expiredAt = Date.parse(prepReservation('card-clean-first')!.expiresAt);
    const cleaned = await releaseExpiredPrepReservation('card-clean-first', expiredAt, () =>
      hold.release(),
    );
    const settled = await settlePrepReservation(
      opened.jobCardId,
      opened.leaseToken,
      expiredAt,
      () => hold.settle().then(() => undefined),
    );
    let wrote = false;
    const late = await commitPrepStep({
      jobCardId: 'card-clean-first',
      token: opened.leaseToken,
      now: expiredAt,
      write: async () => {
        wrote = true;
        return { match_json: { score: 1 } };
      },
    });
    expect(cleaned).toBe(true);
    expect(settled).toBe(false);
    expect(late.ok).toBe(false);
    expect(wrote).toBe(false);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(prepReservation('card-clean-first')?.status).toBe('released');
  });

  it('AC-09-49 并发时结算与清理恰有一边成功', async () => {
    const repo = new MemoryRepo();
    const { opened, hold } = await reserved(repo, 'card-race');
    const exp = Date.parse(opened.expiresAt);
    const [settled, cleaned] = await Promise.all([
      settlePrepReservation(opened.jobCardId, opened.leaseToken, exp - 1, () =>
        hold.settle().then(() => undefined),
      ),
      releaseExpiredPrepReservation(opened.jobCardId, exp, () => hold.release()),
    ]);
    expect(Number(settled) + Number(cleaned)).toBe(1);
    if (settled) {
      expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
      expect(prepReservation('card-race')?.status).toBe('settled');
    } else {
      expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
      expect(prepReservation('card-race')?.status).toBe('released');
    }
  });

  it('AC-09-49 重试换新 lease_token 后旧结果被丢弃，预留只有一个终态', async () => {
    const repo = new MemoryRepo();
    const { now, opened, hold } = await reserved(repo, 'card-rotate');
    expect(await notePrepStep2Failed(opened.jobCardId, opened.leaseToken, now)).toBe(true);
    const rotated = await rotatePrepReservation(opened.jobCardId, now);
    expect(rotated?.leaseToken).toBeTruthy();
    expect(rotated?.leaseToken).not.toBe(opened.leaseToken);
    let wrote = false;
    const stale = await commitPrepStep({
      jobCardId: 'card-rotate',
      token: opened.leaseToken,
      now,
      settle: () => hold.settle().then(() => undefined),
      write: async () => {
        wrote = true;
        return 1;
      },
    });
    expect(stale.ok).toBe(false);
    expect(wrote).toBe(false);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    const fresh = await commitPrepStep({
      jobCardId: 'card-rotate',
      token: rotated!.leaseToken,
      now,
      settle: () => hold.settle().then(() => undefined),
      write: async () => ({ ok: true }),
    });
    expect(fresh.ok).toBe(true);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(prepReservation('card-rotate')?.status).toBe('settled');
    expect(await releaseExpiredPrepReservations(new Date(now + 60 * 60 * 1000))).toBe(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });
});

describe('AC-09-49 步骤写入', () => {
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

  function install(onMatch: (jobCardId: string) => Promise<void>) {
    const repo = new MemoryRepo();
    const jobCards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    const provider = new MockProvider({
      reply: (req: ProviderRequest) => {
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
      async chat(req) {
        if (req.scene === 'job_match' && req.job_card_id) await onMatch(req.job_card_id);
        return gw.chat(req);
      },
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
    return { repo, jobCards, ctx };
  }

  it('AC-09-49 清理胜出时步骤 2 不写匹配、不结算，并记 late_result_discarded', async () => {
    const { repo, jobCards, ctx } = install(async (jobCardId) => {
      const lease = prepReservation(jobCardId);
      if (!lease) return;
      await releaseExpiredPrepReservations(new Date(lease.expiresAt));
    });
    const card = await jobCards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const out = await runPrepPipeline(ctx, card.id);
    const saved = await jobCards.get(UID, card.id);
    expect(saved?.match_json).toBeNull();
    expect(saved?.step_status.match).not.toBe('ok');
    expect(out.analyze_status).not.toBe('ready');
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    const late = repo.events.filter((event) => event.name === 'late_result_discarded');
    expect(late).toHaveLength(1);
    expect(late[0]?.props).toEqual({
      job_card_id: card.id,
      kind: 'jobprep_daily',
      step: 'match',
    });
    expect(JSON.stringify(late[0]?.props)).not.toContain(JD);
    expect(prepReservation(card.id)?.status).toBe('released');
  });

  it('AC-09-49 重试令牌轮换后旧的步骤 2 结果被丢弃', async () => {
    const { repo, jobCards, ctx } = install(async (jobCardId) => {
      const lease = prepReservation(jobCardId);
      if (!lease || lease.phase !== 'running') return;
      await notePrepStep2Failed(jobCardId, lease.leaseToken, ctx.clock.now().getTime());
    });
    const card = await jobCards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    await runPrepPipeline(ctx, card.id);
    const saved = await jobCards.get(UID, card.id);
    expect(saved?.match_json).toBeNull();
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(prepReservation(card.id)?.status).toBe('reserved');
    expect(prepReservation(card.id)?.phase).toBe('awaiting_retry');
    const late = repo.events.filter((event) => event.name === 'late_result_discarded');
    expect(late).toHaveLength(1);
    expect(late[0]?.props).toEqual({
      job_card_id: card.id,
      kind: 'jobprep_daily',
      step: 'match',
    });
  });

  it('AC-09-49 白名单保留 jobprep 的 kind，丢掉 JD、简历、题目和邮箱正文', () => {
    const body = {
      jd_text: JD,
      resume_text: `简历${'文'.repeat(40)}`,
      question_text: `题目${'文'.repeat(40)}`,
      content: `邮箱正文${'文'.repeat(40)}`,
      email: 'probe.user@fictional.test',
    };
    expect(
      filterEventProps(
        'late_result_discarded',
        { job_card_id: 'card-match', kind: 'jobprep_daily', step: 'match', ...body },
        'server',
      ),
    ).toEqual({ job_card_id: 'card-match', kind: 'jobprep_daily', step: 'match' });
    expect(
      filterEventProps(
        'late_result_discarded',
        { job_card_id: 'card-plan', kind: 'jobprep_daily', step: 'plan', ...body },
        'server',
      ),
    ).toEqual({ job_card_id: 'card-plan', kind: 'jobprep_daily', step: 'plan' });
    expect(
      filterEventProps(
        'late_result_discarded',
        { job_card_id: 'card-q', kind: 'questions_daily', step: 'questions', ...body },
        'server',
      ),
    ).toEqual({ job_card_id: 'card-q', kind: 'questions_daily', step: 'questions' });
    const stuffed = '岗'.repeat(55);
    expect(
      filterEventProps(
        'late_result_discarded',
        { job_card_id: 'card-match', kind: stuffed, step: stuffed },
        'server',
      ),
    ).toEqual({ job_card_id: 'card-match' });
    expect(
      filterEventProps('late_result_discarded', { kind: 'jobprep_daily', step: 'match' }, 'client'),
    ).toBeNull();
  });
});
