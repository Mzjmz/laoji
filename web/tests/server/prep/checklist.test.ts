/**
 * 步骤 3 备战清单。经 plan.ts 调用 job_plan，不计次。
 * 清单 id 落库时生成；勾选和改文案不变，重新生成才换。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PATCH } from '@/app/api/v1/job-cards/[jobCardId]/checklist/route';
import { GET } from '@/app/api/v1/job-cards/[jobCardId]/route';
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
import { PrepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { generateChecklist } from '@/server/prep/checklist';
import type { PrepFeatureSnapshot } from '@/server/prep/truth-strategy';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const DAY = '2026-10-28';
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const OFF: PrepFeatureSnapshot = { feature_p1_1b_enabled: false, feature_p1_1d_enabled: false };
const ON: PrepFeatureSnapshot = { feature_p1_1b_enabled: false, feature_p1_1d_enabled: true };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function modelBody(strategy: boolean) {
  const checklist = [{ text: '补一条指标口径笔记' }, { text: '整理 Spark 分区要点' }];
  if (!strategy) return { checklist };
  return {
    checklist,
    strategy: [
      { title: '先补口径', why: '岗位看指标', action: '去补笔记', follow_up: '口径谁定的' },
    ],
  };
}

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function install(opts: { fault?: string; body?: unknown } = {}) {
  const repo = new MemoryRepo();
  repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 1, reserved: 0 }]);
  const db = new PrepCardDb();
  setPrepCardDb(db);
  let body: unknown = opts.body ?? modelBody(false);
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
  const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
  setDeps({
    repo,
    clock: ctx.clock,
    embedder: ctx.embedder,
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  return {
    repo,
    db,
    ctx,
    provider,
    log,
    setBody(next: unknown) {
      body = next;
    },
  };
}

async function readyCard(db: PrepCardDb, userId = UID, flags: PrepFeatureSnapshot = OFF) {
  const card = await db.repo.create({ user_id: userId, title: '数据开发', jd_text: JD });
  const row = db.repo.rows.get(card.id)!;
  row.step_status = { breakdown: 'ok', match: 'ok', plan: 'pending' };
  row.analyze_status = 'generating';
  row.breakdown_json = {
    summary: '这个岗位要做离线数仓。',
    skills: [
      { name: 'Hive', kind: 'hard', weight: 70 },
      { name: '沟通', kind: 'soft', weight: 30 },
    ],
  };
  row.match_json = {
    score: 40,
    confidence: 'low',
    basis: 'kb',
    skills: [
      { name: 'Hive', level: 'mastered' },
      { name: '指标口径', level: 'gap' },
      { name: 'Spark', level: 'partial' },
    ],
  };
  row.config_snapshot = { ...flags };
  return row;
}

type Item = { id: string; text: string; done: boolean; target_category_id: string | null };

function checklistOf(card: { plan?: unknown }) {
  const plan = card.plan as { checklist?: Item[]; strategy?: unknown } | null;
  return plan?.checklist ?? [];
}

describe('备战清单步骤 3', () => {
  beforeEach(() => {
    setPrepCardDb(null);
    setDeps(null);
  });
  afterEach(() => {
    setPrepCardDb(null);
    setDeps(null);
  });

  it('AC-09-8 只根据缺口和部分掌握生成清单，id 稳定且不计次', async () => {
    const { repo, db, ctx, provider, log } = install();
    const card = await readyCard(db);
    const view = await generateChecklist(ctx, db, card.id);
    const items = checklistOf(view);
    expect(items.map((item) => item.text)).toEqual(['补一条指标口径笔记', '整理 Spark 分区要点']);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
    for (const item of items) {
      expect(item.id).toMatch(UUID);
      expect(item.done).toBe(false);
    }
    expect(view).toMatchObject({
      analyze_status: 'ready',
      phase: 'done',
      progress: 100,
      last_error: null,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    expect(view.plan).not.toHaveProperty('strategy');
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const sent = provider.calls[0]!;
    expect(sent).toMatchObject({ scene: 'job_plan', model: 'grok-4.3', reasoning: 'low' });
    const user = sent.messages[1]?.content ?? '';
    expect(user).toContain('指标口径');
    expect(user).toContain('Spark');
    expect(user).not.toContain('负责离线数仓与指标口径');
    expect(sent.messages[0]?.content ?? '').not.toMatch(/面试策略/);
    expect(log.rows[0]).toMatchObject({ scene: 'job_plan', step: 3, counted: false, ok: true });
  });

  it('AC-09-8 策略开关打开时同次写入策略，清单 id 仍由服务端生成', async () => {
    const { db, ctx, provider } = install({ body: modelBody(true) });
    const card = await readyCard(db, UID, ON);
    const view = await generateChecklist(ctx, db, card.id);
    const items = checklistOf(view);
    expect(items).toHaveLength(2);
    expect(items.every((item) => UUID.test(item.id))).toBe(true);
    expect(view.plan).toMatchObject({
      strategy: [{ title: '先补口径', action: '去补笔记' }],
    });
    expect(provider.calls[0]!.messages[0]?.content ?? '').toMatch(/面试策略/);
    expect(JSON.stringify(provider.calls[0]!.json_schema)).toContain('follow_up');
    const saved = await call(PATCH, 'PATCH', {
      params: { jobCardId: card.id },
      body: { items: [{ ...items[0]!, done: true }, items[1]!] },
    });
    expect(saved.status).toBe(200);
    expect(checklistOf(saved.body ?? {})[0]).toMatchObject({ id: items[0]!.id, done: true });
    expect(saved.body).toMatchObject({ plan: { strategy: [{ title: '先补口径' }] } });
  });

  it('AC-09-8 勾选和改文案后 GET 仍在，重新生成才换 id', async () => {
    const { db, ctx, setBody } = install();
    const card = await readyCard(db);
    const created = await generateChecklist(ctx, db, card.id);
    const first = checklistOf(created)[0]!;
    const category = '33333333-3333-4333-8333-333333333333';
    const patched = await call(PATCH, 'PATCH', {
      path: `/api/v1/job-cards/${card.id}/checklist`,
      params: { jobCardId: card.id },
      body: {
        items: [
          { ...first, done: true, text: '改成补口径笔记', target_category_id: category },
          { id: 'new-item', text: '再补一条分区笔记', done: false },
        ],
      },
    });
    expect(patched.status).toBe(200);
    expect(checklistOf(patched.body ?? {})[0]).toMatchObject({
      id: first.id,
      done: true,
      text: '改成补口径笔记',
      target_category_id: category,
    });
    const got = await call(GET, 'GET', { params: { jobCardId: card.id } });
    expect(got.status).toBe(200);
    expect(checklistOf(got.body ?? {}).map((item) => item.id)).toEqual([first.id, 'new-item']);
    expect(checklistOf(got.body ?? {})[0]).toMatchObject({ done: true, text: '改成补口径笔记' });
    setBody({ checklist: [{ text: '换成全新的一条' }] });
    const again = await generateChecklist(ctx, db, card.id);
    const next = checklistOf(again);
    expect(next.map((item) => item.text)).toEqual(['换成全新的一条']);
    expect(next[0]!.id).not.toBe(first.id);
    expect(next[0]!.done).toBe(false);
    const refreshed = await call(GET, 'GET', { params: { jobCardId: card.id } });
    expect(checklistOf(refreshed.body ?? {})[0]!.id).toBe(next[0]!.id);
  });

  it('AC-09-8 别人的卡和缺卡是 404，拆解未完成是 409，都不调用模型', async () => {
    const { db, ctx, provider, repo } = install();
    const other = await readyCard(db, OTHER);
    const missing = await call(PATCH, 'PATCH', {
      params: { jobCardId: crypto.randomUUID() },
      body: { items: [] },
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND' });
    const cross = await call(PATCH, 'PATCH', {
      params: { jobCardId: other.id },
      body: { items: [{ id: 'x', text: '不该写上', done: true }] },
    });
    expect(cross.status).toBe(404);
    await expect(generateChecklist(ctx, db, other.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const bare = await db.repo.create({ user_id: UID, title: '还没拆', jd_text: JD });
    await expect(generateChecklist(ctx, db, bare.id)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect((await db.repo.get(OTHER, other.id))?.plan_json).toBeNull();
  });

  it('AC-09-8 缺 id、超 50 项、空文案返回 400，已存清单不变', async () => {
    const { db, ctx } = install();
    const card = await readyCard(db);
    const created = await generateChecklist(ctx, db, card.id);
    const before = checklistOf(created);
    const missingId = await call(PATCH, 'PATCH', {
      params: { jobCardId: card.id },
      body: { items: [{ text: before[0]!.text, done: true }] },
    });
    expect(missingId.status).toBe(400);
    expect(missingId.body).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'id' } });
    const tooMany = await call(PATCH, 'PATCH', {
      params: { jobCardId: card.id },
      body: {
        items: Array.from({ length: 51 }, (_, i) => ({ id: `i${i}`, text: '一条', done: false })),
      },
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body).toMatchObject({ details: { field: 'items' } });
    const blank = await call(PATCH, 'PATCH', {
      params: { jobCardId: card.id },
      body: { items: [{ id: before[0]!.id, text: '   ', done: true }] },
    });
    expect(blank.status).toBe(400);
    expect(blank.body).toMatchObject({ details: { field: 'text' } });
    const got = await call(GET, 'GET', { params: { jobCardId: card.id } });
    expect(checklistOf(got.body ?? {})).toEqual(before);
  });

  it('AC-09-8 JSON 不合法或超时则步骤失败，不释放也不再扣', async () => {
    const bad = install({ body: { checklist: [{ text: 1 }] } });
    const card = await readyCard(bad.db);
    const failed = await generateChecklist(bad.ctx, bad.db, card.id);
    expect(failed).toMatchObject({
      analyze_status: 'partial',
      phase: 'awaiting_retry',
      plan: null,
      last_error: 'prep.failed',
      progress: 0,
      step_status: { plan: 'failed' },
    });
    expect(usage(bad.repo)).toEqual({ used: 1, reserved: 0 });
    const timed = install({ fault: 'job_plan:timeout' });
    const second = await readyCard(timed.db);
    const again = await generateChecklist(timed.ctx, timed.db, second.id);
    expect(again).toMatchObject({
      analyze_status: 'partial',
      plan: null,
      last_error: 'prep.failed',
    });
    expect(usage(timed.repo)).toEqual({ used: 1, reserved: 0 });
    expect(timed.log.rows.every((row) => row.scene === 'job_plan' && row.counted === false)).toBe(
      true,
    );
  });
});
