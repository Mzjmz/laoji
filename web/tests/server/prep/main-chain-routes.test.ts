/**
 * Q29-03 面试准备主链。不调用 setBreakdownCards / setPrepCardDb / setMatchCards / setQuestionCards。
 * 只调用路由处理函数。本文件不设置 PREP_REPO。
 * 假 LLM 第一次 job_match 返回空对象，让步骤 2 失败；之后的 job_match 给齐档位。
 *
 * DEFECT: POST /job-cards/{id}/breakdown 只执行 generateBreakdown（scene=job_analyze）。
 * openapi 要求 202 之后串行 job_analyze → job_match → job_plan，步骤 2 失败则
 * analyze_status=partial、plan=skipped，再由 POST /retry 跑到 ready。
 * 路由没有调用 runPrepPipeline。GET 仍是 generating，match=pending，模型场景只有 job_analyze。
 * 卡不是 partial 时 POST /retry 返回 409 STATE_CONFLICT（reason=not_partial）。
 * 勾选、押题、改状态，以及 jobprep_daily 只结算 1 次，都接在这条断链后面。不改产品代码。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as postBreakdown } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import { PATCH as patchChecklist } from '@/app/api/v1/job-cards/[jobCardId]/checklist/route';
import { PATCH as patchQuestion } from '@/app/api/v1/job-cards/[jobCardId]/questions/[questionId]/route';
import { POST as postQuestions } from '@/app/api/v1/job-cards/[jobCardId]/questions/route';
import { POST as postRetry } from '@/app/api/v1/job-cards/[jobCardId]/retry/route';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { GET as getQuota } from '@/app/api/v1/quota/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import type { GatewayRequest, GatewayResult } from '@/server/llm/gateway';
import type { ChatScene } from '@/server/llm/types';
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
const MATCH_OK = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN_OK = { checklist: [{ text: '补一条指标口径笔记' }] };
const CATS = [
  'self_awareness',
  'project',
  'technical',
  'behavioral',
  'learning',
  'pressure',
] as const;
const QUESTIONS = {
  questions: CATS.flatMap((category) =>
    [1, 2].map((n) => ({
      category,
      stem: `${category} 的第 ${n} 题请结合岗位`,
      skill: 'Hive',
      basis: 'jd',
      entry_ids: [] as string[],
      quote: '',
      points: ['考察口径是否清楚', '先写定义再举例'],
    })),
  ),
};

type QuotaItem = {
  key: string;
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
};
type CheckItem = { id: string; text: string; done: boolean };
type QuestionItem = { id: string; status: string };

function reply(content: unknown): GatewayResult {
  return {
    content: JSON.stringify(content),
    model: 'grok-4.7',
    attempts: 1,
    usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
    cost_usd: 0,
  };
}

function llm(scenes: ChatScene[]): Llm {
  let matchCalls = 0;
  return {
    async chat(req: GatewayRequest): Promise<GatewayResult> {
      scenes.push(req.scene);
      if (req.scene === 'job_match') {
        matchCalls += 1;
        return reply(matchCalls === 1 ? {} : MATCH_OK);
      }
      if (req.scene === 'job_plan') return reply(PLAN_OK);
      if (req.scene === 'job_questions') return reply(QUESTIONS);
      return reply(BREAKDOWN);
    },
    async *stream() {
      throw new Error('unused');
    },
  };
}

async function quota() {
  const res = await call(getQuota, 'GET', { path: '/api/v1/quota' });
  expect(res.status).toBe(200);
  const items = (res.body?.items ?? []) as QuotaItem[];
  for (const row of items) {
    expect(row.remaining).toBe(Math.max(0, row.limit - row.used - row.reserved));
  }
  const jobprep = items.find((row) => row.key === 'jobprep_daily');
  if (!jobprep) throw new Error('GET /quota missing jobprep_daily');
  return { items, jobprep };
}

function cardParams(id: string) {
  return { path: `/api/v1/job-cards/${id}`, params: { jobCardId: id } };
}

describe('面试准备主链跨路由', () => {
  const scenes: ChatScene[] = [];

  beforeEach(() => {
    clearRateLimitMemory();
    scenes.length = 0;
    const repo = new MemoryRepo();
    repo.featureQuestionsEnabled = true;
    const ctx = memCtx(repo, undefined, new MockEmbedder(), llm(scenes));
    setDeps({
      repo: ctx.repo,
      clock: ctx.clock,
      embedder: ctx.embedder,
      llm: ctx.llm,
      tokens: { verify: async (t) => (t === TOKEN ? ctx.userId : null) },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
  });
  afterEach(() => {
    clearRateLimitMemory();
    setDeps(null);
  });

  it('不注入 set*Cards：建卡和删除不扣 jobprep_daily，GET /quota 前后一致', async () => {
    const before = await quota();
    expect(before.jobprep).toMatchObject({ used: 0, reserved: 0 });
    const created = await call(postR.POST, 'POST', {
      path: '/api/v1/job-cards',
      body: { jd_text: JD, title: '主链' },
    });
    expect(created.status).toBe(201);
    const id = created.body?.id as string;
    expect(created.body?.step_status).toEqual({
      breakdown: 'pending',
      match: 'pending',
      plan: 'pending',
    });
    const removed = await call(cardR.DELETE, 'DELETE', cardParams(id));
    expect(removed.status).toBe(204);
    const gone = await call(cardR.GET, 'GET', cardParams(id));
    expect(gone.status).toBe(404);
    const after = await quota();
    expect(after.items).toEqual(before.items);
  });

  it.fails(
    'DEFECT: POST /breakdown 不跑步骤 2，GET 不是 partial，主链到不了 ready 和只扣 1 次',
    async () => {
      const before = await quota();
      expect(before.jobprep).toMatchObject({ used: 0, reserved: 0 });
      const created = await call(postR.POST, 'POST', {
        path: '/api/v1/job-cards',
        body: { jd_text: JD, title: '主链' },
      });
      expect(created.status).toBe(201);
      const id = created.body?.id as string;

      const started = await call(postBreakdown, 'POST', {
        path: `/api/v1/job-cards/${id}/breakdown`,
        params: { jobCardId: id },
      });
      expect(started.status).toBe(202);

      let partial = await call(cardR.GET, 'GET', cardParams(id));
      for (let i = 0; i < 8 && partial.body?.analyze_status === 'generating'; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        partial = await call(cardR.GET, 'GET', cardParams(id));
      }
      expect(partial.status).toBe(200);
      expect(
        partial.body?.analyze_status,
        `DEFECT scenes=${scenes.join(',')} step=${JSON.stringify(partial.body?.step_status)}`,
      ).toBe('partial');
      expect(partial.body?.step_status).toEqual({
        breakdown: 'ok',
        match: 'failed',
        plan: 'skipped',
      });
      const held = await quota();
      expect(held.jobprep.used).toBe(before.jobprep.used);

      const retried = await call(postRetry, 'POST', {
        path: `/api/v1/job-cards/${id}/retry`,
        params: { jobCardId: id },
      });
      expect(retried.status).toBe(202);

      const ready = await call(cardR.GET, 'GET', cardParams(id));
      expect(ready.status).toBe(200);
      expect(ready.body?.analyze_status).toBe('ready');
      expect(ready.body?.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
      const charged = await quota();
      expect(charged.jobprep).toMatchObject({ used: before.jobprep.used + 1, reserved: 0 });

      const plan = ready.body?.plan as { checklist?: CheckItem[] } | null;
      const item = plan?.checklist?.[0];
      expect(item?.id).toBeTruthy();
      const ticked = await call(patchChecklist, 'PATCH', {
        path: `/api/v1/job-cards/${id}/checklist`,
        params: { jobCardId: id },
        body: { items: [{ id: item?.id, text: item?.text, done: true }] },
      });
      expect(ticked.status).toBe(200);
      const tickedItems = (ticked.body?.plan as { checklist?: CheckItem[] } | null)?.checklist;
      expect(tickedItems?.find((row) => row.id === item?.id)?.done).toBe(true);
      expect((await quota()).jobprep.used).toBe(before.jobprep.used + 1);

      const asked = await call(postQuestions, 'POST', {
        path: `/api/v1/job-cards/${id}/questions`,
        params: { jobCardId: id },
      });
      expect(asked.status).toBe(202);
      const questions = (asked.body?.questions ?? []) as QuestionItem[];
      const questionId = questions[0]?.id;
      expect(questionId).toBeTruthy();
      expect((await quota()).jobprep.used).toBe(before.jobprep.used + 1);

      const patched = await call(patchQuestion, 'PATCH', {
        path: `/api/v1/job-cards/${id}/questions/${questionId}`,
        params: { jobCardId: id, questionId },
        body: { status: 'viewed' },
      });
      expect(patched.status).toBe(204);
      const afterPatch = await call(cardR.GET, 'GET', cardParams(id));
      const stored = (afterPatch.body?.questions ?? []) as QuestionItem[];
      expect(stored.find((row) => row.id === questionId)?.status).toBe('viewed');
      expect((await quota()).jobprep.used).toBe(before.jobprep.used + 1);

      const removed = await call(cardR.DELETE, 'DELETE', cardParams(id));
      expect(removed.status).toBe(204);
      const gone = await call(cardR.GET, 'GET', cardParams(id));
      expect(gone.status).toBe(404);

      const after = await quota();
      expect(after.jobprep).toMatchObject({ used: before.jobprep.used + 1, reserved: 0 });
      for (const row of before.items) {
        const now = after.items.find((itemRow) => itemRow.key === row.key);
        expect(now?.limit).toBe(row.limit);
        if (row.key === 'jobprep_daily') {
          expect(now).toMatchObject({ used: row.used + 1, reserved: 0 });
        } else if (row.key === 'questions_daily') {
          expect(now).toMatchObject({ used: row.used + 1, reserved: 0 });
        } else {
          expect(now).toMatchObject({
            used: row.used,
            reserved: row.reserved,
            remaining: row.remaining,
          });
        }
      }
    },
  );
});
