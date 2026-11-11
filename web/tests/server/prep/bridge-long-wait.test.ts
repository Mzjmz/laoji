/** bridge 跑过 5 分钟不被取消；整理超过 60 秒后刷新仍能读到结果。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getOrganize, POST as postOrganize } from '@/app/api/v1/organize/route';
import { GET as getCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import {
  POST as postMatch,
  maxDuration as matchLimit,
} from '@/app/api/v1/job-cards/[jobCardId]/match/route';
import {
  POST as postRetry,
  maxDuration as retryLimit,
} from '@/app/api/v1/job-cards/[jobCardId]/retry/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { setDetachSchedule } from '@/server/http/detach';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  StaticConfigSource,
  type GatewayRequest,
  type LLMProvider,
} from '@/server/llm';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import { clearRetryLedger } from '@/server/prep/retry';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const T0 = Date.parse('2026-10-28T02:00:00.000Z');
const FIVE = 5 * 60 * 1000;
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const skills = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const MATCH = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN = { checklist: [{ text: '补一条指标口径笔记' }] };
const ORGANIZE = { items: [{ title: '整理标题', content_md: '整理后的正文' }] };

function bridgeLlm(waitMs: number, bodyFor: (scene: string) => unknown) {
  const seen: GatewayRequest[] = [];
  let n = 0;
  const provider: LLMProvider = {
    name: 'bridge',
    async chat(req) {
      n += 1;
      if (n === 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (req.signal.aborted) throw new Error('aborted');
      return {
        content: JSON.stringify(bodyFor(req.scene)),
        usage: { tokens_in: 1, tokens_cached: 0, tokens_out: 1 },
      };
    },
    async embed() {
      throw new Error('unused');
    },
    async *stream() {
      throw new Error('unused');
    },
  };
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log: new InMemoryLogWriter(),
    env: {},
  });
  const llm: Llm = {
    chat: (req) => {
      seen.push(req);
      return gw.chat(req);
    },
    async *stream() {
      throw new Error('unused');
    },
  };
  return { llm, seen };
}

function install(llm: Llm) {
  const repo = new MemoryRepo();
  memCtx(repo);
  setDeps({
    repo,
    clock: { now: () => new Date(T0) },
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (token) => (token === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  return repo;
}

async function seed(failed: boolean) {
  const row = await prepCardDb().repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
  await prepCardDb().repo.applyBreakdown(UID, row.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills },
  });
  await prepCardDb().repo.applyMatch(UID, row.id, {
    step_status: {
      breakdown: 'ok',
      match: failed ? 'failed' : 'ok',
      plan: failed ? 'skipped' : 'pending',
    },
    match_json: failed ? null : { skills: [] },
    match_score: failed ? null : 10,
    match_basis: failed ? null : 'none',
    confidence: failed ? null : 'low',
    last_error: failed ? 'prep.failed' : null,
  });
  if (!failed) {
    await prepCardDb().repo.applyPlan(UID, row.id, {
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      plan_json: PLAN,
      progress: 100,
    });
  }
  return row.id;
}

describe('bridge 长等待不被 60 秒取消', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setPrepCardDb(null);
    setMatchCards(null);
    clearRetryLedger();
    setDetachSchedule(null);
    setDeps(null);
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    setDetachSchedule(null);
    setPrepCardDb(null);
    setMatchCards(null);
    clearRetryLedger();
    setDeps(null);
  });

  it('match 跑满 5 分钟仍成功，刷新后匹配还在', async () => {
    expect(matchLimit).toBe(900);
    const { llm, seen } = bridgeLlm(FIVE, (scene) => (scene === 'job_plan' ? PLAN : MATCH));
    install(llm);
    setDetachSchedule(() => undefined);
    const id = await seed(false);
    const posted = await call(postMatch, 'POST', {
      path: `/api/v1/job-cards/${id}/match`,
      params: { jobCardId: id },
    });
    expect(posted.status).toBe(202);
    expect(posted.body).toMatchObject({
      analyze_status: 'generating',
      step_status: { match: 'running' },
    });
    expect(Date.now() - T0).toBeLessThan(FIVE);
    expect(seen[0]?.deadlineAt).toBeGreaterThanOrEqual(T0 + matchLimit * 1000);
    await vi.advanceTimersByTimeAsync(FIVE);
    const got = await call(getCard, 'GET', {
      path: `/api/v1/job-cards/${id}`,
      params: { jobCardId: id },
    });
    expect(got.body).toMatchObject({ id, step_status: { breakdown: 'ok', match: 'ok' } });
    expect(got.body?.match).toMatchObject({
      skills: [{ name: 'Hive' }, { name: 'Spark' }, { name: '沟通' }],
    });
  });

  it('retry 跑满 5 分钟仍成功，刷新后结果还在', async () => {
    expect(retryLimit).toBe(900);
    const { llm, seen } = bridgeLlm(FIVE, (scene) => (scene === 'job_plan' ? PLAN : MATCH));
    const repo = install(llm);
    await repo.reserveQuota(UID, 'jobprep_daily', '2026-10-28');
    setDetachSchedule(() => undefined);
    const id = await seed(true);
    const posted = await call(postRetry, 'POST', {
      path: `/api/v1/job-cards/${id}/retry`,
      params: { jobCardId: id },
    });
    expect(posted.status).toBe(202);
    expect(posted.body).toMatchObject({ step_status: { match: 'running' } });
    expect(Date.now() - T0).toBeLessThan(FIVE);
    expect(seen[0]?.deadlineAt).toBeGreaterThanOrEqual(T0 + retryLimit * 1000);
    await vi.advanceTimersByTimeAsync(FIVE);
    const got = await call(getCard, 'GET', {
      path: `/api/v1/job-cards/${id}`,
      params: { jobCardId: id },
    });
    expect(got.body).toMatchObject({
      id,
      analyze_status: 'ready',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
  });

  it('organize 超过 60 秒不被取消，刷新后结果还在', async () => {
    const { llm, seen } = bridgeLlm(70_000, () => ORGANIZE);
    install(llm);
    let settled = false;
    const pending = call(postOrganize, 'POST', {
      path: '/api/v1/organize',
      body: { source: { text: '一段需要整理的笔记内容' } },
    }).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    const posted = await pending;
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ original_text: '一段需要整理的笔记内容' });
    expect(seen[0]?.deadlineAt).toBeGreaterThanOrEqual(T0 + 900_000);
    const listed = await call(getOrganize, 'GET', { path: '/api/v1/organize' });
    const items = listed.body?.items as { original_text?: string }[];
    expect(items.map((item) => item.original_text)).toContain('一段需要整理的笔记内容');
  });
});
