/** AC-09-50：步骤 2 失败后预留保持 reserved，到期是受理日上海 24:00。过 15 分钟的清理不释放。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setDeps } from '@/server/kb/context';
import { shanghaiDate } from '@/server/kb/clock';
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
import { setMatchCards } from '@/server/prep/match-service';
import { releaseExpiredPrepReservations, runPrepPipeline } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { prepReservation } from '@/server/prep/reservation';
import { memCtx, UID } from '../kb/helpers';

const DAY = '2026-10-28';
const DAY_END = '2026-10-28T16:00:00.000Z';
const NEXT_DAY_END = '2026-10-29T16:00:00.000Z';
const FIFTEEN_MIN = 15 * 60 * 1000;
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

function usage(repo: MemoryRepo, date: string) {
  const row = repo.usage.get(`${UID}:${date}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function clockAt(startIso: string) {
  let ms = Date.parse(startIso);
  return {
    now: () => new Date(ms),
    advance(deltaMs: number) {
      ms += deltaMs;
    },
  };
}

function install(clock: ReturnType<typeof clockAt>) {
  const repo = new MemoryRepo();
  const jobCards = new MemoryJobCardRepo(() => clock.now());
  const provider = new MockProvider({
    reply: (req: ProviderRequest) => {
      if (req.scene === 'job_analyze') return JSON.stringify(good);
      return JSON.stringify({});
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
  ctx.clock = clock;
  setDeps({
    repo,
    clock,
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
  return { repo, jobCards, ctx, clock };
}

async function failStep2(startIso: string) {
  const env = install(clockAt(startIso));
  const card = await env.jobCards.create({ user_id: UID, title: '数据开发', jd_text: JD });
  const out = await runPrepPipeline(env.ctx, card.id);
  return { ...env, card, out, day: shanghaiDate(new Date(startIso)) };
}

describe('步骤 2 失败后的预留到期', () => {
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

  it('AC-09-50 上午 10:00 受理，步骤 2 失败后预留到受理日 24:00，再过 15 分钟清理 used 与 reserved 不变', async () => {
    const start = '2026-10-28T02:00:00.000Z';
    const { repo, clock, card, out, day } = await failStep2(start);
    expect(day).toBe(DAY);
    expect(out).toMatchObject({
      phase: 'awaiting_retry',
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(prepReservation(card.id)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      acceptedAt: start,
      quotaDate: DAY,
      expiresAt: DAY_END,
    });
    expect(prepReservation(card.id)?.expiresAt).not.toBe(
      new Date(Date.parse(start) + FIFTEEN_MIN).toISOString(),
    );
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });

    clock.advance(FIFTEEN_MIN);
    expect(await releaseExpiredPrepReservations(clock.now())).toBe(0);
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });
    expect(prepReservation(card.id)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      expiresAt: DAY_END,
    });
  });

  it('AC-09-50 傍晚 22:40 受理，到期仍是同一受理日 24:00，15 分钟清理后 used 与 reserved 不变', async () => {
    const start = '2026-10-28T14:40:00.000Z';
    const { repo, clock, card, out, day } = await failStep2(start);
    expect(day).toBe(DAY);
    expect(out.phase).toBe('awaiting_retry');
    expect(prepReservation(card.id)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      acceptedAt: start,
      quotaDate: DAY,
      expiresAt: DAY_END,
    });
    expect(prepReservation(card.id)?.expiresAt).not.toBe(
      new Date(Date.parse(start) + FIFTEEN_MIN).toISOString(),
    );
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });

    clock.advance(FIFTEEN_MIN);
    expect(clock.now().toISOString() < DAY_END).toBe(true);
    expect(await releaseExpiredPrepReservations(clock.now())).toBe(0);
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });
    expect(prepReservation(card.id)?.status).toBe('reserved');
  });

  it('AC-09-50 北京时间 23:59 受理，到期是当日 24:00 而不是次日；未到点清理不变，再过 15 分钟跨日后才释放且 used 不变', async () => {
    const start = '2026-10-28T15:59:00.000Z';
    const { repo, clock, card, out, day } = await failStep2(start);
    expect(day).toBe(DAY);
    expect(out).toMatchObject({
      phase: 'awaiting_retry',
      analyze_status: 'partial',
      step_status: { match: 'failed', plan: 'skipped' },
    });
    const reserved = prepReservation(card.id);
    expect(reserved).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      acceptedAt: start,
      quotaDate: DAY,
      expiresAt: DAY_END,
    });
    expect(reserved?.expiresAt).not.toBe(NEXT_DAY_END);
    expect(reserved?.expiresAt).not.toBe('2026-10-29T00:00:00.000Z');
    expect(reserved?.expiresAt).not.toBe(new Date(Date.parse(start) + FIFTEEN_MIN).toISOString());
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });
    expect(await releaseExpiredPrepReservations(clock.now())).toBe(0);
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 1 });

    clock.advance(FIFTEEN_MIN);
    expect(shanghaiDate(clock.now())).toBe('2026-10-29');
    expect(clock.now().getTime()).toBeGreaterThan(Date.parse(DAY_END));
    expect(await releaseExpiredPrepReservations(clock.now())).toBe(1);
    expect(usage(repo, day)).toEqual({ used: 0, reserved: 0 });
    expect(usage(repo, '2026-10-29')).toEqual({ used: 0, reserved: 0 });
    expect(prepReservation(card.id)).toMatchObject({
      status: 'released',
      phase: 'awaiting_retry',
      expiresAt: DAY_END,
      releaseReason: 'expired',
    });
  });
});
