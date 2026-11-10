/** 假钟 + 慢上游：超时步按原规则收场，并且不跑过路由 maxDuration。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  POST as postBreakdown,
  maxDuration as breakdownLimit,
} from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import {
  POST as postRetry,
  maxDuration as retryLimit,
} from '@/app/api/v1/job-cards/[jobCardId]/retry/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setServiceClient } from '@/server/db/supabase';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  StaticConfigSource,
  UpstreamError,
  type LLMProvider,
} from '@/server/llm';
import {
  setBreakdownCards,
  setBreakdownCircuitReader,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { clearRetryLedger, retryReservation } from '@/server/prep/retry';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const DAY = '2026-10-28';
const T0 = Date.parse('2026-10-28T02:00:00.000Z');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const skills = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function hangProvider(): LLMProvider & { calls: number } {
  const provider = {
    name: 'slow',
    calls: 0,
    async chat(req: Parameters<LLMProvider['chat']>[0]): Promise<never> {
      provider.calls += 1;
      return await new Promise<never>((_, reject) => {
        const onAbort = () => reject(new UpstreamError('timeout', 'slow'));
        if (req.signal.aborted) onAbort();
        else req.signal.addEventListener('abort', onAbort, { once: true });
      });
    },
    async embed() {
      throw new Error('unused');
    },
    async *stream() {
      throw new Error('unused');
    },
  };
  return provider;
}

function beginSlow() {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const provider = hangProvider();
  const repo = new MemoryRepo();
  memCtx(repo);
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log,
    env: {},
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  setDeps({
    repo,
    clock: { now: () => new Date(T0) },
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCircuitReader(null);
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  return { provider, repo, log };
}

async function runUntil<T>(pending: Promise<T>, limitMs: number): Promise<T> {
  const started = Date.now();
  let settled = false;
  const done = pending.then((value) => {
    settled = true;
    return value;
  });
  await vi.advanceTimersByTimeAsync(limitMs - 2_000);
  expect(settled, 'ran past the request deadline').toBe(true);
  expect(Date.now() - started).toBeLessThanOrEqual(limitMs);
  return done;
}

function reset() {
  clearRateLimitMemory();
  setServiceClient(null);
  setBreakdownCards(null);
  setBreakdownFlagReader(null);
  setBreakdownCircuitReader(null);
  setPrepCardDb(null);
  clearRetryLedger();
  setDeps(null);
}

describe('岗位解析请求时限', () => {
  beforeEach(() => {
    reset();
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    reset();
  });

  it('AC-09-9 慢模型在截止前失败并释放预留', async () => {
    const { provider, repo, log } = beginSlow();
    const cards = new MemoryJobCardRepo(() => new Date(T0));
    setBreakdownCards(cards);
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const res = await runUntil(
      call(postBreakdown, 'POST', {
        path: `/api/v1/job-cards/${card.id}/breakdown`,
        params: { jobCardId: card.id },
      }),
      breakdownLimit * 1000,
    );
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      analyze_status: 'failed',
      phase: 'failed',
      last_error: 'prep.failed',
      step_status: { breakdown: 'failed' },
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(provider.calls).toBe(3);
    expect(log.rows.length).toBeGreaterThan(0);
    expect(log.rows.every((row) => row.error === 'timeout' && row.ok === false)).toBe(true);
  });

  it('AC-09-17a 慢模型重试步骤 2 仍停在 partial 且保留预留', async () => {
    const { provider, repo, log } = beginSlow();
    const db = prepCardDb();
    const row = await db.repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
    await db.repo.applyBreakdown(UID, row.id, {
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
      breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills },
    });
    await db.repo.applyMatch(UID, row.id, {
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
      match_json: null,
      match_score: null,
      match_basis: null,
      confidence: null,
      last_error: 'prep.failed',
    });
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const res = await runUntil(
      call(postRetry, 'POST', {
        path: `/job-cards/${row.id}/retry`,
        params: { jobCardId: row.id },
      }),
      retryLimit * 1000,
    );
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      analyze_status: 'partial',
      phase: 'awaiting_retry',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(retryReservation(row.id)).toMatchObject({ status: 'reserved', phase: 'awaiting_retry' });
    // 路由截止已是 15 分钟，场景 60s 超时后的重试不再被截止掐掉，仍是 3 次后失败。
    expect(provider.calls).toBe(3);
    expect(log.rows.every((row) => row.error === 'timeout' && row.scene === 'job_match')).toBe(
      true,
    );
  });
});
