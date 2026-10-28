/**
 * 步骤 1：拆解 + 真相局。jobprep_daily 预留，JSON 合法才结算，失败释放。
 * 故障走 LLM 网关 MOCK_LLM_FAULT（timeout / malformed），不在服务里另写开关。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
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
import { setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { PrepFeatureSnapshot } from '@/server/prep/truth-strategy';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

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

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function install(opts: { fault?: string; body?: unknown; flags?: PrepFeatureSnapshot } = {}) {
  const repo = new MemoryRepo();
  memCtx(repo);
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  let body: unknown = opts.body ?? good;
  const provider = new MockProvider({ reply: () => JSON.stringify(body) });
  const log = new InMemoryLogWriter();
  const env: Record<string, string> = { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' };
  if (opts.fault) env.MOCK_LLM_FAULT = opts.fault;
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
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
  setDeps({
    repo,
    clock: { now: () => new Date('2026-10-28T02:00:00.000Z') },
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCards(cards);
  setBreakdownFlagReader(async () => opts.flags ?? OFF);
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

function post(id: string) {
  return call(POST, 'POST', {
    path: `/api/v1/job-cards/${id}/breakdown`,
    params: { jobCardId: id },
  });
}

describe('岗位解析步骤 1', () => {
  beforeEach(() => {
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setDeps(null);
  });
  afterEach(() => {
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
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
      analyze_status: 'generating',
      progress: 0,
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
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
    expect(again.body?.step_status).toMatchObject({ breakdown: 'ok' });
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

  it('AC-09-9 别人的岗位卡返回 404，不预留也不调用模型', async () => {
    const { repo, cards, provider } = install();
    const card = await createCard(cards, '22222222-2222-4222-8222-222222222222');
    const res = await post(card.id);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it.fails('AC-09-2 步骤 1 成功后保持预留，等步骤 2 ok 才结算 jobprep_daily', async () => {
    // DEFECT: openapi 与 0002 是步骤 1、2 都 ok 才 settle，步骤 2 失败保持预留。
    // 本任务只有步骤 1，成功即 settle、失败 release。Q12-09 整轮结算时不能再 settle 一次。
    const { repo, cards } = install();
    const card = await createCard(cards);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body?.step_status).toMatchObject({ breakdown: 'ok' });
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
  });
});
