/**
 * AC-09-42：1b/1d 关闭时 prompt、schema、响应都不含该段。
 * AC-09-44：押题开关关闭时接口返回 FEATURE_DISABLED，不扣次、不调模型、不写 questions_json。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as postBreakdown } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import * as cardRoute from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as listRoute from '@/app/api/v1/job-cards/route';
import { POST as postQuestions } from '@/app/api/v1/job-cards/[jobCardId]/questions/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
} from '@/server/llm';
import { setQuestionsOp } from '@/server/prep/flags';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { acceptPlan, buildPlanRequest } from '@/server/prep/truth-strategy';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const DAY = '2026-10-28';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const truth = {
  strengths: ['有离线数仓经验'],
  challenges: ['口径变化快'],
  advice: '先写清指标定义',
};
const skills = [
  { name: 'Hive', kind: 'hard', weight: 40 },
  { name: 'Spark', kind: 'hard', weight: 30 },
  { name: '沟通', kind: 'soft', weight: 30 },
];
const career_paths = [
  { track: 'tech_expert', desc: '深耕计算引擎' },
  { track: 'biz_expert', desc: '对齐指标口径' },
  { track: 'general', desc: '数据质量可迁移' },
];
const good = {
  summary: '这个岗位要做离线数仓和指标口径。',
  skills,
  career_paths,
  truth,
};
const planSource = {
  summary: '核心解读',
  skills: [{ name: 'Hive', kind: 'hard' as const }],
  gaps: [{ name: 'Spark', level: 'gap' as const }],
};
const planRaw = JSON.stringify({
  checklist: [{ text: '补一条口径笔记' }],
  strategy: [{ title: '口径', why: '易错', action: '去补笔记', follow_up: '怎么核对' }],
});

function usage(repo: MemoryRepo, key: string) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === key);
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function install(flags: { p1b: boolean; p1d: boolean; questions?: boolean }) {
  const repo = new MemoryRepo();
  repo.featureP1bEnabled = flags.p1b;
  repo.featureP1dEnabled = flags.p1d;
  repo.featureQuestionsEnabled = flags.questions === true;
  memCtx(repo);
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  const provider = new MockProvider({ reply: () => JSON.stringify(good) });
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
  setDeps({
    repo,
    clock: { now: () => new Date('2026-10-28T02:00:00.000Z') },
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCards(cards);
  setBreakdownFlagReader(null);
  return { repo, cards, provider };
}

describe('岗位解析开关与押题开关', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setQuestionsOp(null);
    setPrepCardDb(null);
    setDeps(null);
  });
  afterEach(() => {
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setQuestionsOp(null);
    setPrepCardDb(null);
    setDeps(null);
  });

  it('AC-09-42 feature_p1_1b_enabled=false feature_p1_1d_enabled=true 时真相局不生成，策略段仍在请求里', async () => {
    const { cards, provider } = install({ p1b: false, p1d: true });
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const res = await call(postBreakdown, 'POST', {
      path: `/api/v1/job-cards/${card.id}/breakdown`,
      params: { jobCardId: card.id },
    });
    expect(res.status).toBe(202);
    expect(res.body?.breakdown).not.toHaveProperty('truth');
    expect(JSON.stringify(res.body?.breakdown)).not.toContain('有离线数仓经验');
    const sent = provider.calls[0]!;
    expect(sent.scene).toBe('job_analyze');
    expect(sent.messages[0]?.content ?? '').not.toMatch(/岗位真相局|避雷/);
    expect(JSON.stringify(sent.json_schema)).not.toContain('"truth"');
    const plan = buildPlanRequest(planSource, {
      feature_p1_1b_enabled: false,
      feature_p1_1d_enabled: true,
    });
    expect(plan.messages[0]?.content).toContain('面试策略');
    expect(JSON.stringify(plan.json_schema)).toContain('"strategy"');
    expect(acceptPlan(planRaw, planFlags(false, true)).strategy).toHaveLength(1);
    expect(provider.calls.every((item) => item.scene !== 'job_questions')).toBe(true);
  });

  it('AC-09-42 feature_p1_1b_enabled=true feature_p1_1d_enabled=false 时策略不生成，真相局正常返回', async () => {
    const { cards, provider } = install({ p1b: true, p1d: false });
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const res = await call(postBreakdown, 'POST', {
      path: `/api/v1/job-cards/${card.id}/breakdown`,
      params: { jobCardId: card.id },
    });
    expect(res.status).toBe(202);
    expect(res.body?.breakdown).toMatchObject({ truth });
    const sent = provider.calls[0]!;
    expect(sent.messages[0]?.content ?? '').toMatch(/优势[\s\S]*挑战[\s\S]*避雷/);
    expect(JSON.stringify(sent.json_schema)).toContain('"advice"');
    expect(sent.messages[0]?.content ?? '').not.toContain('面试策略');
    const plan = buildPlanRequest(planSource, {
      feature_p1_1b_enabled: true,
      feature_p1_1d_enabled: false,
    });
    expect(plan.messages[0]?.content ?? '').not.toContain('面试策略');
    expect(JSON.stringify(plan.json_schema)).not.toContain('strategy');
    expect(JSON.stringify(plan.json_schema)).toContain('checklist');
    const accepted = acceptPlan(planRaw, planFlags(true, false));
    expect(accepted).not.toHaveProperty('strategy');
    expect(accepted.checklist).toHaveLength(1);
  });

  it('AC-09-42 GET /job-cards/{id} 按 config_snapshot 去掉关闭段，开启段仍返回', async () => {
    install({ p1b: false, p1d: false });
    const created = await call(listRoute.POST, 'POST', {
      body: { jd_text: JD, title: '快照裁剪' },
    });
    expect(created.status).toBe(201);
    const row = [...prepCardDb().repo.rows.values()].find((item) => item.title === '快照裁剪');
    expect(row).toBeTruthy();
    row!.breakdown_json = { summary: '核心解读', truth };
    row!.plan_json = {
      checklist: [{ text: '补一条口径笔记' }],
      strategy: [{ title: '口径', why: '易错', action: '去补笔记', follow_up: '怎么核对' }],
    };
    row!.config_snapshot = { feature_p1_1b_enabled: false, feature_p1_1d_enabled: false };
    const hidden = await call(cardRoute.GET, 'GET', { params: { jobCardId: row!.id } });
    expect(hidden.status).toBe(200);
    expect(hidden.body?.breakdown).toMatchObject({ summary: '核心解读' });
    expect(hidden.body?.breakdown).not.toHaveProperty('truth');
    expect(hidden.body?.plan).toMatchObject({ checklist: [{ text: '补一条口径笔记' }] });
    expect(hidden.body?.plan).not.toHaveProperty('strategy');
    row!.config_snapshot = { feature_p1_1b_enabled: true, feature_p1_1d_enabled: true };
    const shown = await call(cardRoute.GET, 'GET', { params: { jobCardId: row!.id } });
    expect(shown.body?.breakdown).toMatchObject({ truth });
    expect(shown.body?.plan).toHaveProperty('strategy');
  });

  it('AC-09-44 feature_questions_enabled=false 时押题接口返回 FEATURE_DISABLED，不扣次不调模型', async () => {
    const { repo, cards, provider } = install({ p1b: false, p1d: false, questions: false });
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'questions_daily', used: 2, reserved: 1 }]);
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    let ran = false;
    setQuestionsOp(() => {
      ran = true;
      return Promise.resolve(new Response(null, { status: 202 }));
    });
    const res = await call(postQuestions, 'POST', {
      path: `/api/v1/job-cards/${card.id}/questions`,
      params: { jobCardId: card.id },
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'FEATURE_DISABLED',
      details: { feature: 'feature_questions_enabled' },
    });
    expect(resolveError(res.body as ApiErrorBody, 'prep').key).toBe('prep.coming_soon');
    expect(ran).toBe(false);
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo, 'questions_daily')).toEqual({ used: 2, reserved: 1 });
    expect((await cards.get(UID, card.id))?.questions_json).toBeNull();
    const missing = await call(postQuestions, 'POST', {
      path: '/api/v1/job-cards/missing/questions',
      params: { jobCardId: '00000000-0000-4000-8000-000000000099' },
    });
    expect(missing.status).toBe(403);
    expect(missing.body).toMatchObject({ code: 'FEATURE_DISABLED' });
    expect(provider.calls).toHaveLength(0);
  });

  it('AC-09-44 完成岗位解析不调用押题模型、不写 questions_json', async () => {
    const { repo, cards, provider } = install({ p1b: false, p1d: false, questions: false });
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'questions_daily', used: 1, reserved: 0 }]);
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const res = await call(postBreakdown, 'POST', {
      path: `/api/v1/job-cards/${card.id}/breakdown`,
      params: { jobCardId: card.id },
    });
    expect(res.status).toBe(202);
    expect(provider.calls.map((item) => item.scene)).toEqual(['job_analyze']);
    const stored = await cards.get(UID, card.id);
    expect(stored?.questions_json).toBeNull();
    expect(stored?.questions_status).toBe('none');
    expect(usage(repo, 'questions_daily')).toEqual({ used: 1, reserved: 0 });
  });

  it.fails('AC-09-44 DEFECT: openapi POST /job-cards/{jobCardId}/questions 未声明 403', () => {
    // DEFECT: x-error-codes 定义 FEATURE_DISABLED=403（feature_* 开关）。
    // 该 operation 的 responses 没有 403。直调仍返回这个码，不改契约。
    const yaml = readFileSync(new URL('../../../../api/openapi.yaml', import.meta.url), 'utf8');
    const start = yaml.indexOf('  /job-cards/{jobCardId}/questions:');
    const end = yaml.indexOf('  /job-cards/{jobCardId}/questions/{questionId}:');
    expect(yaml.slice(start, end)).toMatch(/"403"/);
  });
});

function planFlags(p1b: boolean, p1d: boolean) {
  return { feature_p1_1b_enabled: p1b, feature_p1_1d_enabled: p1d };
}
