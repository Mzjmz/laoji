/**
 * POST /breakdown 走整段流水线。三步成功结算 1 次 jobprep_daily；步骤 1 失败释放。
 * 故障走 LLM 网关 MOCK_LLM_FAULT（timeout / malformed），不在服务里另写开关。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { setServiceClient } from '@/server/db/supabase';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
} from '@/server/llm';
import {
  setBreakdownCards,
  setBreakdownCircuitReader,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { setPrepReservations } from '@/server/prep/pipeline';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { PrepFeatureSnapshot } from '@/server/prep/truth-strategy';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const OTHER_TOKEN = 'tok-other';

const DAY = '2026-10-28';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const OFF: PrepFeatureSnapshot = {
  feature_p1_1b_enabled: false,
  feature_p1_1d_enabled: false,
};
const ON: PrepFeatureSnapshot = { feature_p1_1b_enabled: true, feature_p1_1d_enabled: false };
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
const truth = {
  strengths: ['有离线数仓经验'],
  challenges: ['口径变化快'],
  advice: '先写清指标定义',
};
const good = { summary: '这个岗位要做离线数仓和指标口径。', skills, career_paths, truth };
const matchOk = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const planOk = { checklist: [{ text: '补一条指标口径笔记' }] };

function usage(repo: MemoryRepo, userId = UID) {
  const row = repo.usage.get(`${userId}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function copyOf(body: Record<string, unknown> | null, ctx: 'prep' | 'default' = 'prep') {
  return resolveError(body as ApiErrorBody, ctx);
}

function install(
  opts: { fault?: string; body?: unknown; flags?: PrepFeatureSnapshot; circuit?: boolean } = {},
) {
  const repo = new MemoryRepo();
  memCtx(repo);
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  let body: unknown = opts.body ?? good;
  const provider = new MockProvider({
    reply: (req) => {
      if (req.scene === 'job_match') return JSON.stringify(matchOk);
      if (req.scene === 'job_plan') return JSON.stringify(planOk);
      return JSON.stringify(body);
    },
  });
  const log = new InMemoryLogWriter();
  const env: Record<string, string> = { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' };
  if (opts.fault) env.MOCK_LLM_FAULT = opts.fault;
  const config = new ConfigProvider(
    new StaticConfigSource(opts.circuit ? { circuit_enabled: true, daily_budget_usd: 0 } : {}),
    0,
  );
  const gw = new LLMGateway({
    provider,
    config,
    log,
    env,
    sleep: async () => {},
    timeoutMsOverride: 30,
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  const owner = repo.profiles.get(UID);
  if (owner) repo.profiles.set(OTHER, { ...owner, id: OTHER, email: 'b@example.com' });
  setDeps({
    repo,
    clock: { now: () => new Date('2026-10-28T02:00:00.000Z') },
    embedder: new MockEmbedder(),
    llm,
    tokens: {
      verify: async (t) => (t === TOKEN ? UID : t === OTHER_TOKEN ? OTHER : null),
    },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCards(cards);
  setBreakdownFlagReader(async () => opts.flags ?? OFF);
  setBreakdownCircuitReader(async () => {
    const cfg = await config.get();
    return {
      circuit_enabled: cfg.circuit_enabled,
      daily_budget_usd: cfg.daily_budget_usd,
      spent_usd: await log.todaySpendUsd(),
    };
  });
  return {
    repo,
    cards,
    provider,
    log,
    setBody(next: unknown) {
      body = next;
    },
  };
}

async function createCard(cards: MemoryJobCardRepo, userId = UID) {
  return cards.create({ user_id: userId, title: '数据开发', jd_text: JD });
}

function post(id: string, token?: string) {
  return call(POST, 'POST', {
    path: `/api/v1/job-cards/${id}/breakdown`,
    params: { jobCardId: id },
    ...(token ? { token } : {}),
  });
}

describe('岗位解析步骤 1', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setServiceClient(null);
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
    setPrepReservations(null);
    setDeps(null);
  });
  afterEach(() => {
    clearRateLimitMemory();
    setServiceClient(null);
    vi.unstubAllEnvs();
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
    setPrepReservations(null);
    setDeps(null);
  });

  it('AC-09-2 有 JD 时生成核心解读、硬软技能和三条发展线，并结算 1 次 jobprep_daily', async () => {
    const { repo, cards, provider } = install();
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    const breakdown = res.body?.breakdown as {
      summary: string;
      skills: { kind: string }[];
      career_paths: { track: string }[];
    };
    expect(breakdown.summary).toContain('离线数仓');
    expect(breakdown.skills.map((s) => s.kind).sort()).toEqual(['hard', 'hard', 'soft']);
    expect(breakdown.career_paths.map((p) => p.track).sort()).toEqual([
      'biz_expert',
      'general',
      'tech_expert',
    ]);
    expect(res.body).toMatchObject({
      analyze_status: 'ready',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      last_error: null,
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const sent = provider.calls[0]!;
    expect(sent).toMatchObject({ scene: 'job_analyze', model: 'grok-4.7', reasoning: 'low' });
    expect(sent.messages[1]?.content).toContain('负责离线数仓');
  });

  it('AC-09-14 开关打开时真相局含优势、挑战和避雷建议', async () => {
    const { repo, cards, provider } = install({ flags: ON });
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body?.breakdown).toMatchObject({ truth });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const sys = provider.calls[0]!.messages[0]?.content ?? '';
    expect(sys).toMatch(/优势[\s\S]*挑战[\s\S]*避雷/);
    expect(JSON.stringify(provider.calls[0]!.json_schema)).toContain('"advice"');
  });

  it('AC-09-14 关闭真相局时不生成该段，模型多写的优势也不返回', async () => {
    const { repo, cards, provider } = install({ flags: OFF });
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body?.breakdown).not.toHaveProperty('truth');
    expect(JSON.stringify(res.body?.breakdown)).not.toContain('有离线数仓经验');
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const sys = provider.calls[0]!.messages[0]?.content ?? '';
    expect(sys).not.toMatch(/岗位真相局|避雷/);
  });

  it('AC-09-9 JSON 校验失败不扣次，修正后重试只结算 1 次', async () => {
    const { repo, cards, setBody } = install({ body: { summary: '只有一段' } });
    const card = await createCard(cards);
    const failed = await post(card.id);
    expect(failed.status).toBe(202);
    expect(failed.body).toMatchObject({
      analyze_status: 'failed',
      phase: 'failed',
      last_error: 'prep.failed',
      breakdown: null,
      step_status: { breakdown: 'failed' },
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    setBody(good);
    const again = await post(card.id);
    expect(again.status).toBe(202);
    expect(again.body?.step_status).toMatchObject({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-9 MOCK_LLM_FAULT=job_analyze:timeout 经测试钩子失败且不扣次', async () => {
    const { repo, cards, log } = install({ fault: 'job_analyze:timeout' });
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ analyze_status: 'failed', last_error: 'prep.failed' });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(log.rows.length).toBeGreaterThan(0);
    expect(log.rows.every((row) => row.scene === 'job_analyze' && row.ok === false)).toBe(true);
    expect(log.rows.every((row) => row.counted === false)).toBe(true);
  });

  it('AC-09-9 MOCK_LLM_FAULT=job_analyze:malformed 非法 JSON 不扣次', async () => {
    const { repo, cards } = install({ fault: 'job_analyze:malformed' });
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      analyze_status: 'failed',
      breakdown: null,
      last_error: 'prep.failed',
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-2 jobprep_daily 已满时 429 QUOTA_EXCEEDED，不调用模型也不预留', async () => {
    const { repo, cards, provider } = install();
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 10, reserved: 0 }]);
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'jobprep_daily', limit: 10, remaining: 0 },
    });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 10, reserved: 0 });
    const stored = await cards.get(UID, card.id);
    expect(stored?.step_status.breakdown).toBe('pending');
    expect(stored?.config_snapshot).toBeNull();
  });

  it('AC-09-11 一分钟内第 3 次生成提示 prep.too_fast，不结算也不预留', async () => {
    const { repo, cards, provider } = install();
    const reserve = vi.spyOn(repo, 'reserveQuota');
    const ids = [
      (await createCard(cards)).id,
      (await createCard(cards)).id,
      (await createCard(cards)).id,
    ];
    expect((await post(ids[0]!)).status).toBe(202);
    expect((await post(ids[1]!)).status).toBe(202);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    const untouched = await cards.get(UID, ids[2]!);
    const denied = await post(ids[2]!);
    expect(denied.status).toBe(429);
    expect(denied.body).toMatchObject({
      code: 'RATE_LIMITED',
      message: '操作太频繁，请 1 分钟后再试',
      details: { scope: 'jobprep' },
    });
    expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(copyOf(denied.body)).toMatchObject({
      key: 'prep.too_fast',
      text: '操作太频繁，请 1 分钟后再试',
    });
    expect(copyOf(denied.body, 'default').key).toBe('prep.too_fast');
    expect(provider.calls).toHaveLength(6);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    expect(await cards.get(UID, ids[2]!)).toEqual(untouched);
    const again = await post(ids[2]!);
    expect(again.body).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'jobprep' } });
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
  });

  it('AC-09-11 前两次校验失败不扣次，第 3 次频控不预留也不调用模型', async () => {
    const { repo, cards, provider } = install({ body: { summary: '只有一段' } });
    const reserve = vi.spyOn(repo, 'reserveQuota');
    const card = await createCard(cards);
    expect((await post(card.id)).status).toBe(202);
    expect((await post(card.id)).status).toBe(202);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    const denied = await post(card.id);
    expect(denied.status).toBe(429);
    expect(denied.body).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'jobprep' } });
    expect(copyOf(denied.body).key).toBe('prep.too_fast');
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(provider.calls).toHaveLength(2);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    const stored = await cards.get(UID, card.id);
    expect(stored?.step_status.breakdown).toBe('failed');
    expect(stored?.last_error).toBe('prep.failed');
  });

  it('AC-09-11 频控按用户计算，另一用户在同一分钟仍可生成并预留', async () => {
    const { repo, cards } = install();
    const mine = await createCard(cards);
    expect((await post(mine.id)).status).toBe(202);
    expect((await post(mine.id)).status).toBe(202);
    const blocked = await post(mine.id);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'jobprep' } });
    const theirs = await createCard(cards, OTHER);
    const ok = await post(theirs.id, OTHER_TOKEN);
    expect(ok.status).toBe(202);
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
    expect(usage(repo, OTHER)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-11 额度已满时频控仍在预留之前，一分钟内第 3 次是 prep.too_fast', async () => {
    const { repo, cards, provider } = install();
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 10, reserved: 0 }]);
    const reserve = vi.spyOn(repo, 'reserveQuota');
    const card = await createCard(cards);
    const first = await post(card.id);
    const second = await post(card.id);
    expect(first.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'jobprep_daily', limit: 10, remaining: 0 },
    });
    expect(copyOf(first.body).key).toBe('quota.exhausted');
    expect(second.body).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    const third = await post(card.id);
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'jobprep' } });
    expect(copyOf(third.body).key).toBe('prep.too_fast');
    expect(reserve).not.toHaveBeenCalled();
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 10, reserved: 0 });
  });

  it('AC-09-10a 默认 jobprep_daily 为 10，第 11 次 429 QUOTA_EXCEEDED，不预留', async () => {
    const { repo, cards, provider } = install();
    const reserve = vi.spyOn(repo, 'reserveQuota');
    const card = await createCard(cards);
    // 日配额跨分钟。清掉固定窗口后，第 11 次才会走到配额而不是频控。
    for (let n = 1; n <= 10; n += 1) {
      clearRateLimitMemory();
      const res = await post(card.id);
      expect(res.status, `第 ${n} 次`).toBe(202);
      expect(usage(repo)).toEqual({ used: n, reserved: 0 });
    }
    clearRateLimitMemory();
    const denied = await post(card.id);
    expect(denied.status).toBe(429);
    expect(denied.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'jobprep_daily', limit: 10, remaining: 0 },
    });
    expect(copyOf(denied.body).key).toBe('quota.exhausted');
    expect(copyOf(denied.body, 'default').key).toBe('quota.exhausted');
    expect(provider.calls).toHaveLength(30);
    expect(reserve).toHaveBeenCalledTimes(10);
    expect(usage(repo)).toEqual({ used: 10, reserved: 0 });
  });

  it('AC-09-9 别人的岗位卡返回 404，不预留也不调用模型', async () => {
    const { repo, cards, provider } = install();
    const card = await createCard(cards, '22222222-2222-4222-8222-222222222222');
    const res = await post(card.id);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-16-5 熔断打开时三次调用都返回 503，不占每分钟名额也不预留', async () => {
    const { repo, cards } = install({ circuit: true });
    const reserve = vi.spyOn(repo, 'reserveQuota');
    const card = await createCard(cards);
    const first = await post(card.id);
    expect(first.status).toBe(503);
    expect(first.body).toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    expect(reserve).not.toHaveBeenCalled();
    const second = await post(card.id);
    expect(second.status).toBe(503);
    expect(second.body).toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    const third = await post(card.id);
    expect(third.status).toBe(503);
    expect(third.body).toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  async function expectJdPlaceholder(raw: string, placeholder: string) {
    const jd = `负责离线数仓。联系 ${raw}。${'岗'.repeat(40)}`;
    const { cards, provider } = install();
    const card = await cards.create({ user_id: UID, title: '数据开发', jd_text: jd });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    const sent = provider.calls
      .map((item) => item.messages.map((m) => m.content ?? '').join('\n'))
      .join('\n');
    expect(sent).not.toContain(raw);
    expect(sent).toContain(placeholder);
    expect(res.body?.jd_text).toBe(jd);
    expect((await cards.get(UID, card.id))?.jd_text).toBe(jd);
  }

  it('AC-09-26 JD 中的手机号应在调用模型前换成占位符', async () => {
    await expectJdPlaceholder('13800138000', '[手机]');
  });

  it('JD 中的邮箱应在调用模型前换成占位符', async () => {
    await expectJdPlaceholder('jd.contact@example.com', '[邮箱]');
  });

  it('JD 中的身份证号应在调用模型前换成占位符', async () => {
    await expectJdPlaceholder('310115199506121234', '[证件号]');
  });

  it('AC-09-2 三步完成后只结算 1 次 jobprep_daily', async () => {
    const { repo, cards } = install();
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body?.step_status).toMatchObject({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });
});
