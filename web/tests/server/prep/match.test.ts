/** 步骤 2：只用脱敏快照，quote 不在来源里就丢，pending 不调模型。分数走 scorePrepMatch。 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/match/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { ConfigProvider, LLMGateway, MockProvider, StaticConfigSource } from '@/server/llm';
import { InMemoryLogWriter } from '@/server/llm/log';
import { MATCH_PENDING_TASK } from '@/server/prep/match';
import { quoteMatchesSource, setMatchCards, setMatchRedact } from '@/server/prep/match-service';
import { setPrepReservations } from '@/server/prep/pipeline';
import { SupabasePrepReservationRepo } from '@/server/prep/reservation-supabase';
import { notifyRedactWritten } from '@/server/resume/upload-pipeline';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { FileRepo } from '@/server/resume/ports';
import { makeLogger } from '@/server/resume/safe-log';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';
import { makeFakes } from '../resume/fakes';

const RESUME_SAMPLE = fs.readFileSync(
  path.resolve(__dirname, '../../fixtures/resume/resume-redact-sample.md'),
  'utf8',
);

const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const RESUME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SNAP = '三年Hive数仓经验负责指标口径';
const ENTRY = '项目里用Spark做离线计算，日批稳定。';
const SELF = '我做过跨团队沟通推进需求';
const FOREIGN = '他人项目用Flink做实时计算超过三年';
const SKILLS = [
  { name: 'Hive', kind: 'hard', weight: 40 },
  { name: 'Spark', kind: 'hard', weight: 30 },
  { name: '沟通', kind: 'soft', weight: 30 },
];

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:2026-10-28`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function install() {
  const repo = new MemoryRepo();
  memCtx(repo);
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  let body: unknown = {};
  const provider = new MockProvider({ reply: () => JSON.stringify(body) });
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
  setMatchCards(cards);
  return { repo, cards, provider, setBody: (next: unknown) => (body = next) };
}

async function note(repo: MemoryRepo, userId: string, content: string) {
  const space = await repo.insertSpace({
    user_id: userId,
    name: `空间${userId.slice(0, 4)}`,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const cat = await repo.insertCategory({
    user_id: userId,
    space_id: space.id,
    parent_id: null,
    name: '笔记',
    sort: 0,
  });
  return repo.insertEntry({
    user_id: userId,
    space_id: space.id,
    category_id: cat.id,
    title: '数仓笔记',
    question: null,
    key_points: [],
    content_md: content,
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });
}

async function ready(cards: MemoryJobCardRepo, repo: MemoryRepo, snapshot = SNAP) {
  const card = await cards.create({
    user_id: UID,
    title: '数据开发',
    jd_text: JD,
    resume_file_id: RESUME,
    resume_snapshot: snapshot,
    self_intro: SELF,
  });
  await cards.applyBreakdown(UID, card.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    breakdown_json: { skills: SKILLS },
  });
  return {
    card,
    own: await note(repo, UID, ENTRY),
    foreign: await note(repo, OTHER, FOREIGN),
  };
}

function post(id: string) {
  return call(POST, 'POST', { path: `/api/v1/job-cards/${id}/match`, params: { jobCardId: id } });
}

function model(cardId: string, ownId: string, foreignId: string, spark = '用Spark做离线计算') {
  return {
    score: 99,
    skills: [
      {
        name: 'Hive',
        level: 'mastered',
        evidence: [
          { type: 'resume', ref_id: RESUME, quote: '三年Hive数仓经验' },
          { type: 'entry', ref_id: foreignId, quote: '用Flink做实时计算超过三年' },
        ],
      },
      {
        name: 'Spark',
        level: 'mastered',
        evidence: [{ type: 'entry', ref_id: ownId, quote: spark }],
      },
      {
        name: '沟通',
        level: 'partial',
        evidence: [{ type: 'self', ref_id: cardId, quote: '跨团队沟通推进需求' }],
      },
    ],
  };
}

type Stored = {
  id: string;
  idem_key: string;
  status: string;
  job_card_id: string | null;
  kind: string;
  [key: string]: unknown;
};

/** 两个 SupabasePrepReservationRepo 共用这一份行，模拟两个实例。 */
function quotaClient(): SupabaseClient {
  const rows: Stored[] = [];
  return {
    from(table: string) {
      if (table !== 'quota_reservation') throw new Error(table);
      const filters: { key: string; value: unknown }[] = [];
      let action = 'select';
      let payload: Stored | null = null;
      const hit = () => rows.filter((row) => filters.every((f) => row[f.key] === f.value));
      const run = () => {
        if (action === 'insert' && payload) {
          const clash = rows.some(
            (row) =>
              row.idem_key === payload?.idem_key ||
              (payload?.status === 'reserved' &&
                row.status === 'reserved' &&
                row.kind === payload.kind &&
                row.job_card_id === payload.job_card_id),
          );
          if (clash) {
            return {
              data: null,
              error: { code: '23505', message: 'quota_reservation_active_uq' },
              list: [] as Stored[],
            };
          }
          const copy = { ...payload };
          rows.push(copy);
          return { data: copy, error: null, list: [copy] };
        }
        const found = hit();
        if (action === 'update' && payload) for (const row of found) Object.assign(row, payload);
        return { data: found[0] ?? null, error: null, list: found };
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert: (body: Stored) => ((action = 'insert'), (payload = body), api),
        update: (body: Stored) => ((action = 'update'), (payload = body), api),
        eq: (key: string, value: unknown) => (filters.push({ key, value }), api),
        maybeSingle: () => Promise.resolve(run()),
        single: () => {
          const result = run();
          return Promise.resolve(
            result.error || result.data == null
              ? { data: null, error: result.error ?? { code: 'PGRST116' } }
              : { data: result.data, error: null },
          );
        },
      };
      return api;
    },
  } as unknown as SupabaseClient;
}

describe('岗位解析步骤 2 匹配', () => {
  beforeEach(() => {
    setMatchCards(null);
    setDeps(null);
    setPrepReservations(null);
  });
  afterEach(() => {
    setMatchCards(null);
    setDeps(null);
    setPrepReservations(null);
  });

  it('AC-09-3 有简历快照且知识库条目属于本人时给出 0-100 整数分、三档和证据来源', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      match_score: 61,
      match_basis: 'resume',
      confidence: 'normal',
      redact_status: 'ok',
      has_resume: true,
      analyze_status: 'ready',
      step_status: { match: 'ok' },
      match: {
        score: 61,
        basis: 'resume',
        skills: [
          {
            name: 'Hive',
            level: 'mastered',
            evidence: [{ type: 'resume', ref_id: RESUME, quote: '三年Hive数仓经验' }],
          },
          {
            name: 'Spark',
            level: 'partial',
            evidence: [{ type: 'entry', ref_id: own.id, quote: '用Spark做离线计算' }],
          },
          {
            name: '沟通',
            level: 'partial',
            evidence: [{ type: 'self', ref_id: card.id, quote: '跨团队沟通推进需求' }],
          },
        ],
      },
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const user = provider.calls[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(provider.calls[0]).toMatchObject({
      scene: 'job_match',
      model: 'grok-4.3',
      reasoning: 'low',
    });
    expect(user).toContain(SNAP);
    expect(user).toContain(ENTRY);
    expect(user).not.toContain('Flink');
  });

  it('匹配响应带回行上的 j14_free_pending', async () => {
    const { repo, cards, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    const stored = cards.rows.get(card.id);
    if (!stored) throw new Error('missing');
    stored.j14_free_pending = true;
    setBody(model(card.id, own.id, foreign.id));
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body?.j14_free_pending).toBe(true);
  });

  it('AC-09-18 quote 不在原文时丢弃该证据，技能降为 gap，分数按 §4.6 重算', async () => {
    const { repo, cards, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id, '这段完全是模型编造的项目经历'));
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      match_score: 52,
      match: {
        skills: [{ name: 'Hive' }, { name: 'Spark', level: 'gap', evidence: [] }, { name: '沟通' }],
      },
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect(repo.events.find((e) => e.name === 'evidence_validation')?.props).toMatchObject({
      dropped_count: 2,
      kept_count: 2,
    });
  });

  it('AC-09-18 全角标点空白按 N() 对齐后才算子串，短 quote 丢弃', () => {
    expect(quoteMatchesSource('三年Ｈｉｖｅ，数仓经验', '三年Hive，数仓经验负责指标')).toBe(true);
    expect(quoteMatchesSource('三年 Hive\n数仓经验', '三年Hive数仓经验负责指标')).toBe(true);
    expect(quoteMatchesSource('SQL', '熟练 SQL 调优超过三年经验')).toBe(false);
    expect(quoteMatchesSource('这段证据是模型编造的句子', SNAP)).toBe(false);
    expect(quoteMatchesSource('岗'.repeat(121), '岗'.repeat(121))).toBe(false);
  });

  it('AC-09-30 redact_status=pending 时不调用模型、不扣次', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    await setMatchRedact(card.id, 'pending');
    const res = await post(card.id);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'STATE_CONFLICT', details: { reason: 'redacting' } });
    expect(provider.calls).toHaveLength(0);
    // 不扣次：used 仍是 0。预留留下，等脱敏写入 ok 再结算这一笔。
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
  });

  it('AC-09-30 redact_status=failed 时不把简历快照发给模型，按无简历出分并计 1 次', async () => {
    const { repo, cards, provider, setBody } = install();
    const marker = '简历机密片段Hive九年';
    const { card, own } = await ready(cards, repo, marker);
    await setMatchRedact(card.id, 'failed');
    setBody({
      skills: [
        {
          name: 'Spark',
          level: 'mastered',
          evidence: [{ type: 'entry', ref_id: own.id, quote: '用Spark做离线计算' }],
        },
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [{ type: 'resume', ref_id: RESUME, quote: marker }],
        },
      ],
    });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      redact_status: 'failed',
      has_resume: false,
      match_basis: 'kb',
      confidence: 'low',
      match_score: 9,
    });
    const user = provider.calls[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(user).not.toContain(marker);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-18 模型输出不是技能 JSON 时匹配失败且不扣次', async () => {
    const { repo, cards, setBody } = install();
    const { card } = await ready(cards, repo);
    setBody({ score: 99 });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      analyze_status: 'partial',
      phase: 'awaiting_retry',
      last_error: 'prep.failed',
      match: null,
      step_status: { match: 'failed' },
    });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-30 脱敏转为 ok 后服务端自动发起本次匹配且只计 1 次', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    await setMatchRedact(card.id, 'pending');
    expect((await post(card.id)).status).toBe(409);
    expect((await post(card.id)).status).toBe(409);
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    await setMatchRedact(card.id, 'ok');
    expect(provider.calls).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-30 脱敏转为 failed 时释放预留且不调用模型', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    await setMatchRedact(card.id, 'pending');
    expect((await post(card.id)).status).toBe(409);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    await setMatchRedact(card.id, 'failed');
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  /**
   * 上传在写 pending 时才有 file id。测试在这一刻把岗位卡挂上这份简历并登记预留，
   * 终态写入之后由 upload-pipeline 自己通知。
   */
  async function uploadResume(
    cards: MemoryJobCardRepo,
    cardId: string,
    extra: Partial<PipelineDeps> = {},
  ) {
    const f = makeFakes();
    const repo: FileRepo = {
      ...f.repo,
      updateUploadFile: async (userId, id, patch) => {
        const row = await f.repo.updateUploadFile(userId, id, patch);
        if (patch.redact_status === 'pending') {
          const live = cards.rows.get(cardId);
          if (!live) throw new Error('missing card');
          live.resume_file_id = id;
          await setMatchRedact(cardId, 'pending');
          expect((await post(cardId)).status).toBe(409);
          expect((await post(cardId)).status).toBe(409);
        }
        return row;
      },
    };
    const deps: PipelineDeps = {
      repo,
      storage: f.storage,
      parser: f.parser,
      log: makeLogger(() => {}),
      newKey: (userId) => `${userId}/resume-key`,
      ...extra,
    };
    return handleUpload(deps, {
      userId: UID,
      requestId: 'req-redact',
      purpose: 'resume',
      filename: 'cv.md',
      body: new TextEncoder().encode(RESUME_SAMPLE),
    });
  }

  it('AC-09-30 上传脱敏成功后自动发起一次匹配且只计 1 次', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    const other = await cards.create({
      user_id: UID,
      title: '别的岗位',
      jd_text: JD,
      resume_file_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      resume_snapshot: SNAP,
      self_intro: SELF,
    });
    await cards.applyBreakdown(UID, other.id, {
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      breakdown_json: { skills: SKILLS },
    });
    setBody(model(card.id, own.id, foreign.id));
    await setMatchRedact(other.id, 'pending');
    expect((await post(other.id)).status).toBe(409);
    const uploaded = await uploadResume(cards, card.id);
    expect(uploaded).toMatchObject({ status: 201, body: { redact_status: 'ok' } });
    expect(provider.calls).toHaveLength(1);
    // 挂上这份简历的卡结算留下的那一笔。另一张卡的预留还在，不另跑、不另扣。
    expect(usage(repo)).toEqual({ used: 1, reserved: 1 });
  });

  it('AC-09-30 上传脱敏失败不发起匹配', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    const uploaded = await uploadResume(cards, card.id, { redactSkip: ['phone'] });
    expect(uploaded).toMatchObject({
      status: 201,
      body: { redact_status: 'failed', redact_fail_reason: 'strong_rule_hit' },
    });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-30 两个实例之间脱敏结束后挂起的匹配继续，ok 结算一次', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    const client = quotaClient();
    const first = new SupabasePrepReservationRepo(client);
    const second = new SupabasePrepReservationRepo(client);
    setPrepReservations(first);
    await setMatchRedact(card.id, 'pending');
    expect((await post(card.id)).status).toBe(409);
    expect((await post(card.id)).status).toBe(409);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    setPrepReservations(second);
    expect(await second.findActive('jobprep_daily', card.id)).toMatchObject({
      phase: 'running',
      task_id: MATCH_PENDING_TASK,
    });
    await notifyRedactWritten(UID, RESUME, 'ok');
    expect(cards.rows.get(card.id)?.redact_status).toBe('ok');
    expect(provider.calls).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    await notifyRedactWritten(UID, RESUME, 'ok');
    expect(provider.calls).toHaveLength(1);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-30 两个实例之间脱敏 failed 只释放挂起的匹配，不跑模型', async () => {
    const { repo, cards, provider, setBody } = install();
    const { card, own, foreign } = await ready(cards, repo);
    setBody(model(card.id, own.id, foreign.id));
    const client = quotaClient();
    setPrepReservations(new SupabasePrepReservationRepo(client));
    await setMatchRedact(card.id, 'pending');
    expect((await post(card.id)).status).toBe(409);
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    setPrepReservations(new SupabasePrepReservationRepo(client));
    await notifyRedactWritten(UID, RESUME, 'failed');
    expect(cards.rows.get(card.id)?.redact_status).toBe('failed');
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });
});
