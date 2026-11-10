/**
 * 跨路由：POST /job-cards → POST /breakdown → GET /job-cards/{id}。
 * 不调用 setBreakdownCards、setPrepCardDb、setMatchCards、setQuestionCards。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  POST as postBreakdown,
  maxDuration,
} from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { GET as getQuota } from '@/app/api/v1/quota/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import type { GatewayRequest, GatewayResult } from '@/server/llm/gateway';
import { setPrepReservations } from '@/server/prep/pipeline';
import { memCtx } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const JD = '岗'.repeat(60);
const BREAKDOWN = {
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
};
const MATCH = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN = { checklist: [{ text: '补一条指标口径笔记' }] };
type Mode = 'ok' | 'step1' | 'step2';

function replyFor(mode: Mode, scene: string): unknown {
  if (scene === 'job_analyze') return mode === 'step1' ? { summary: '只有一段' } : BREAKDOWN;
  if (scene === 'job_match') return mode === 'step2' ? {} : MATCH;
  return PLAN;
}

function llmFor(mode: Mode, seen: GatewayRequest[]): Llm {
  return {
    async chat(req) {
      seen.push(req);
      return {
        content: JSON.stringify(replyFor(mode, req.scene)),
        model: req.scene === 'job_analyze' ? 'grok-4.7' : 'grok-4.3',
        attempts: 1,
        usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
        cost_usd: 0,
      };
    },
    async *stream() {
      throw new Error('unused');
    },
  };
}

function install(llm: Llm) {
  const ctx = memCtx();
  setDeps({
    repo: ctx.repo,
    clock: ctx.clock,
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? ctx.userId : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
}

function jobprep(body: Record<string, unknown> | null) {
  const items = body?.items as { key: string }[] | undefined;
  return items?.find((item) => item.key === 'jobprep_daily');
}

async function createCard() {
  const created = await call(postR.POST, 'POST', {
    path: '/api/v1/job-cards',
    body: { jd_text: JD, title: '新建' },
  });
  expect(created.status).toBe(201);
  return created.body?.id as string;
}

async function breakdown(id: string) {
  return call(postBreakdown, 'POST', {
    path: `/api/v1/job-cards/${id}/breakdown`,
    params: { jobCardId: id },
  });
}

async function readCard(id: string) {
  return call(cardR.GET, 'GET', {
    path: `/api/v1/job-cards/${id}`,
    params: { jobCardId: id },
  });
}

async function quota() {
  return call(getQuota, 'GET', { path: '/api/v1/quota' });
}

describe('breakdown 串起 analyze → match → plan', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setPrepReservations(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setPrepReservations(null);
    setDeps(null);
  });

  it('路由 maxDuration 为 900', () => {
    expect(maxDuration).toBe(900);
  });

  it('AC-09-2 AC-09-50 跨路由三步成功进度 100，jobprep 只结算 1 次', async () => {
    const seen: GatewayRequest[] = [];
    install(llmFor('ok', seen));
    const before = Date.now();
    const id = await createCard();
    const started = await breakdown(id);
    const after = Date.now();
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({
      analyze_status: 'ready',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    expect(seen.map((req) => req.scene)).toEqual(['job_analyze', 'job_match', 'job_plan']);
    const deadlines = seen.map((req) => req.deadlineAt);
    expect(deadlines.every((at) => at === deadlines[0])).toBe(true);
    expect(deadlines[0]).toBeGreaterThanOrEqual(before + maxDuration * 1000);
    expect(deadlines[0]).toBeLessThanOrEqual(after + maxDuration * 1000);

    const got = await readCard(id);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      id,
      analyze_status: 'ready',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    const left = await quota();
    expect(left.status).toBe(200);
    expect(jobprep(left.body)).toMatchObject({ used: 1, reserved: 0, remaining: 9 });
  });

  it('AC-09-17a 跨路由步骤 2 失败为 partial，jobprep 保留预留', async () => {
    const seen: GatewayRequest[] = [];
    install(llmFor('step2', seen));
    const id = await createCard();
    const started = await breakdown(id);
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({
      analyze_status: 'partial',
      progress: 0,
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    expect(seen.map((req) => req.scene)).toEqual(['job_analyze', 'job_match']);
    const got = await readCard(id);
    expect(got.body).toMatchObject({
      analyze_status: 'partial',
      step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    });
    const left = await quota();
    expect(jobprep(left.body)).toMatchObject({ used: 0, reserved: 1, remaining: 9 });
  });

  it('AC-09-9 跨路由步骤 1 失败不扣次，jobprep 剩余不变', async () => {
    const seen: GatewayRequest[] = [];
    install(llmFor('step1', seen));
    const id = await createCard();
    const started = await breakdown(id);
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({
      analyze_status: 'failed',
      phase: 'failed',
      last_error: 'prep.failed',
      step_status: { breakdown: 'failed', match: 'pending', plan: 'pending' },
    });
    expect(seen.map((req) => req.scene)).toEqual(['job_analyze']);
    const got = await readCard(id);
    expect(got.body).toMatchObject({ analyze_status: 'failed' });
    const left = await quota();
    expect(jobprep(left.body)).toMatchObject({ used: 0, reserved: 0, remaining: 10 });
  });

  it('AC-09-51 跨路由同卡在途第二次 POST 返回 409 TASK_IN_PROGRESS', async () => {
    let release: (value: GatewayResult) => void = () => {};
    const gate = new Promise<GatewayResult>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let held = false;
    const seen: GatewayRequest[] = [];
    const llm: Llm = {
      async chat(req) {
        seen.push(req);
        if (req.scene === 'job_analyze' && !held) {
          held = true;
          entered();
          return gate;
        }
        return {
          content: JSON.stringify(replyFor('ok', req.scene)),
          model: 'grok-4.3',
          attempts: 1,
          usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
          cost_usd: 0,
        };
      },
      async *stream() {
        throw new Error('unused');
      },
    };
    install(llm);
    const id = await createCard();
    const first = breakdown(id);
    await opened;
    const second = await breakdown(id);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({
      code: 'TASK_IN_PROGRESS',
      details: { phase: 'running' },
    });
    expect(seen).toHaveLength(1);
    const mid = await quota();
    expect(jobprep(mid.body)).toMatchObject({ used: 0, reserved: 1, remaining: 9 });

    release({
      content: JSON.stringify(BREAKDOWN),
      model: 'grok-4.7',
      attempts: 1,
      usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
      cost_usd: 0,
    });
    const done = await first;
    expect(done.status).toBe(202);
    expect(done.body).toMatchObject({
      analyze_status: 'ready',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    const left = await quota();
    expect(jobprep(left.body)).toMatchObject({ used: 1, reserved: 0, remaining: 9 });
  });
});
