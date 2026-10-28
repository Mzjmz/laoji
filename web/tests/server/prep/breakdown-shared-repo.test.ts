/**
 * 生产路径不调用 setBreakdownCards / setPrepCardDb / setMatchCards / setQuestionCards。
 * POST /job-cards 写入 prepCardDb().repo，POST /breakdown 必须读到同一张卡。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as postBreakdown } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import type { GatewayResult } from '@/server/llm/gateway';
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
const DONE = { breakdown: 'ok', match: 'ok', plan: 'ok' };
const MATCH = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN = { checklist: [{ text: '补一条指标口径笔记' }] };

function llm(): Llm {
  return {
    async chat(req): Promise<GatewayResult> {
      const content =
        req.scene === 'job_match' ? MATCH : req.scene === 'job_plan' ? PLAN : BREAKDOWN;
      return {
        content: JSON.stringify(content),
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

describe('新建卡与解析共用同一份岗位卡', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    const ctx = memCtx();
    setDeps({
      repo: ctx.repo,
      clock: ctx.clock,
      embedder: new MockEmbedder(),
      llm: llm(),
      tokens: { verify: async (t) => (t === TOKEN ? ctx.userId : null) },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
  });
  afterEach(() => {
    clearRateLimitMemory();
    setDeps(null);
  });

  it('不注入 set*Cards：POST /job-cards 后 POST /breakdown 返回 202，GET 看到步骤已推进', async () => {
    const created = await call(postR.POST, 'POST', {
      path: '/api/v1/job-cards',
      body: { jd_text: JD, title: '新建' },
    });
    expect(created.status).toBe(201);
    const id = created.body?.id as string;
    expect(created.body?.step_status).toEqual({
      breakdown: 'pending',
      match: 'pending',
      plan: 'pending',
    });

    const started = await call(postBreakdown, 'POST', {
      path: `/api/v1/job-cards/${id}/breakdown`,
      params: { jobCardId: id },
    });
    expect(started.status).toBe(202);
    expect(started.body?.step_status).toEqual(DONE);
    expect(started.body?.analyze_status).toBe('ready');
    expect(started.body?.progress).toBe(100);

    const got = await call(cardR.GET, 'GET', {
      path: `/api/v1/job-cards/${id}`,
      params: { jobCardId: id },
    });
    expect(got.status).toBe(200);
    expect(got.body?.id).toBe(id);
    expect(got.body?.step_status).toEqual(DONE);
    expect(got.body?.analyze_status).toBe('ready');
  });
});
