/** AC-09-17a / AC-09-25 / AC-09-43 / AC-09-52：失败步重试。 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/retry/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { GatewayResult } from '@/server/llm/gateway';
import { setBreakdownCircuitReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { clearRetryLedger, retryReservation } from '@/server/prep/retry';
import { memCtx, OTHER, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';

const TOKEN_B = 'tok-other';

const DAY = '2026-10-28';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DAY_END = Date.parse('2026-10-28T16:00:00.000Z');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const skills = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const matchSkills = [
  { name: 'Hive', level: 'gap', evidence: [] },
  { name: 'Spark', level: 'partial', evidence: [] },
  { name: '沟通', level: 'mastered', evidence: [] },
];
const planOk = { checklist: [{ text: '补一条指标口径笔记' }] };
type Mode = 'ok' | 'step2' | 'step3';
type Kind = 'match' | 'plan' | 'none';
const state = { now: Date.parse('2026-10-28T02:00:00.000Z'), mode: 'ok' as Mode, limited: false };
const scenes: string[] = [];
const reply = (scene: string): GatewayResult => {
  const bad =
    (scene === 'job_match' && state.mode === 'step2') ||
    (scene === 'job_plan' && state.mode === 'step3');
  const content = bad
    ? '{}'
    : JSON.stringify(scene === 'job_match' ? { skills: matchSkills } : planOk);
  return { content, model: 'grok-4.3', attempts: 1, usage: ZERO, cost_usd: 0 };
};
const llm: Llm = {
  async chat(req) {
    scenes.push(req.scene);
    return reply(req.scene);
  },
  async *stream() {
    throw new Error('unused');
  },
};
let repo: MemoryRepo;
const usage = () => {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
};
const keyOf = (body: Record<string, unknown> | null) =>
  resolveError(body as ApiErrorBody, 'prep').key;
const scopeOf = (body: Record<string, unknown> | null) => {
  const details = body?.details;
  return details && typeof details === 'object' && !Array.isArray(details)
    ? (details as Record<string, unknown>).scope
    : undefined;
};
const post = (id: string, token?: string) =>
  call(POST, 'POST', {
    params: { jobCardId: id },
    path: `/job-cards/${id}/retry`,
    ...(token ? { token } : {}),
  });
const charge = (used: number, reserved: number) => {
  repo.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used, reserved }]);
};

async function seed(kind: Kind, userId = UID) {
  const db = prepCardDb();
  const row = await db.repo.create({ user_id: userId, title: '数据开发', jd_text: JD });
  if (kind === 'none') return row.id;
  await db.repo.applyBreakdown(userId, row.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills },
  });
  const failed = kind === 'match';
  await db.repo.applyMatch(userId, row.id, {
    step_status: {
      breakdown: 'ok',
      match: failed ? 'failed' : 'ok',
      plan: failed ? 'skipped' : 'pending',
    },
    match_json: failed
      ? null
      : { skills: matchSkills, basis: 'none', score: null, confidence: null },
    match_score: null,
    match_basis: failed ? null : 'none',
    confidence: null,
    last_error: failed ? 'prep.failed' : null,
  });
  if (failed) return row.id;
  await db.repo.applyPlan(userId, row.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'failed' },
    plan_json: null,
    progress: 0,
    last_error: 'prep.failed',
  });
  return row.id;
}

describe('POST /job-cards/{id}/retry', () => {
  beforeEach(() => {
    state.now = Date.parse('2026-10-28T02:00:00.000Z');
    state.mode = 'ok';
    state.limited = false;
    scenes.length = 0;
    repo = new MemoryRepo();
    memCtx(repo, OTHER);
    setDeps({
      ...memCtx(repo, UID, new MockEmbedder(), llm),
      clock: { now: () => new Date(state.now) },
      tokens: {
        verify: async (token) => {
          if (token === TOKEN) return UID;
          if (token === TOKEN_B) return OTHER;
          return null;
        },
      },
      rateLimit: async () =>
        state.limited ? { ok: false, retryAfterSec: 9 } : { ok: true, retryAfterSec: 0 },
    });
    setPrepCardDb(null);
    clearRetryLedger();
    setBreakdownCircuitReader(null);
  });
  afterEach(() => {
    setDeps(null);
    setPrepCardDb(null);
    clearRetryLedger();
    setBreakdownCircuitReader(null);
  });
  it('AC-09-17a 步骤 2 重试成功只结算 1 次并自动跑步骤 3', async () => {
    const id = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const res = await post(id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      analyze_status: 'ready',
      phase: 'done',
      progress: 100,
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
    expect(scenes).toEqual(['job_match', 'job_plan']);
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(retryReservation(id)?.status).toBe('settled');
    expect(JSON.stringify(repo.events)).not.toContain('离线数仓');
  });

  it('AC-09-17a 配额已满时重试不返回额度用尽；再失败则回到 awaiting_retry', async () => {
    state.mode = 'step2';
    const full = await seed('match');
    charge(10, 1);
    const kept = await post(full);
    expect(kept.status).toBe(202);
    expect(kept.body?.phase).toBe('awaiting_retry');
    expect(usage()).toEqual({ used: 10, reserved: 1 });
    state.now = DAY_END - 10 * 60 * 1000;
    const id = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const again = await post(id);
    expect(again.status).toBe(202);
    expect(again.body?.step_status).toMatchObject({ match: 'failed', plan: 'skipped' });
    expect(scenes).toEqual(['job_match', 'job_match']);
    expect(retryReservation(id)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
      expiresAt: DAY_END,
      startedExpiresAt: DAY_END,
    });
  });

  it('AC-09-17b 步骤 3 只跑计划且不改 jobprep', async () => {
    const id = await seed('plan');
    charge(1, 0);
    const res = await post(id);
    expect(res.status).toBe(202);
    expect(res.body?.analyze_status).toBe('ready');
    expect(scenes).toEqual(['job_plan']);
    expect(usage()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-25 第 4 次达每卡上限，跨日后归零且步骤 3 仍不扣次', async () => {
    state.mode = 'step3';
    const id = await seed('plan');
    charge(1, 0);
    for (let i = 0; i < 3; i += 1) expect((await post(id)).status).toBe(202);
    const stamped = repo.events.filter((ev) => ev.name === 'jd_analyze_step_retry');
    expect(stamped.map((ev) => ev.props)).toEqual([
      { step: 'plan', job_card_id: id },
      { step: 'plan', job_card_id: id },
      { step: 'plan', job_card_id: id },
    ]);
    expect(stamped.map((ev) => ev.created_at)).toEqual([
      '2026-10-28T02:00:00.000Z',
      '2026-10-28T02:00:00.000Z',
      '2026-10-28T02:00:00.000Z',
    ]);
    expect(JSON.stringify(stamped)).not.toContain('离线数仓');
    const denied = await post(id);
    expect(denied.status).toBe(429);
    expect(denied.body?.code).toBe('RETRY_LIMIT');
    expect(scopeOf(denied.body)).toBe('card');
    expect(keyOf(denied.body)).toBe('prep.retry_limit_card');
    expect(scenes).toHaveLength(3);
    expect(repo.events.filter((ev) => ev.name === 'jd_analyze_step_retry')).toHaveLength(3);
    state.now = DAY_END;
    state.mode = 'ok';
    const again = await post(id);
    expect(again.status).toBe(202);
    expect(again.body?.analyze_status).toBe('ready');
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(
      repo.events.filter(
        (ev) => ev.name === 'jd_analyze_step_retry' && ev.created_at === '2026-10-28T16:00:00.000Z',
      ),
    ).toHaveLength(1);
  });

  it('AC-09-43 第 11 次每用户重试返回 429 且不调用模型，北京 0 点后归零', async () => {
    state.mode = 'step3';
    const cards = [await seed('plan'), await seed('plan'), await seed('plan'), await seed('plan')];
    charge(1, 0);
    for (const id of cards.slice(0, 3)) {
      for (let i = 0; i < 3; i += 1) expect((await post(id)).status).toBe(202);
    }
    const fourth = cards[3];
    if (!fourth) throw new Error('missing card');
    expect((await post(fourth)).status).toBe(202);
    const denied = await post(fourth);
    expect(denied.status).toBe(429);
    expect(denied.body?.code).toBe('RETRY_LIMIT');
    expect(scopeOf(denied.body)).toBe('user');
    expect(keyOf(denied.body)).toBe('prep.retry_limit_user');
    expect(scenes).toHaveLength(10);
    state.now = DAY_END;
    expect((await post(fourth)).status).toBe(202);
    expect(scenes).toHaveLength(11);
  });

  it('AC-09-43 用户跨卡达到 job_step_retry_user_daily 后 scope=user 且不调用模型', async () => {
    state.mode = 'step3';
    repo.publicConfig.job_step_retry_user_daily = 2;
    const first = await seed('plan');
    const second = await seed('plan');
    expect((await post(first)).status).toBe(202);
    expect((await post(first)).status).toBe(202);
    const denied = await post(second);
    expect(denied.status).toBe(429);
    expect(scopeOf(denied.body)).toBe('user');
    expect(keyOf(denied.body)).toBe('prep.retry_limit_user');
    expect(scenes).toHaveLength(2);
  });

  it('AC-09-52 受理日 24:00 后 RETRY_EXPIRED，释放预留且不调用模型', async () => {
    const id = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    state.now = DAY_END;
    const denied = await post(id);
    expect(denied.status).toBe(409);
    expect(denied.body?.code).toBe('RETRY_EXPIRED');
    expect(keyOf(denied.body)).toBe('prep.retry_expired');
    expect(usage()).toEqual({ used: 0, reserved: 0 });
    expect(retryReservation(id)?.releaseReason).toBe('retry_expired');
    expect((await post(id)).status).toBe(409);
    expect(scenes).toEqual([]);
  });

  it('AC-09-17a 未部分失败、熔断、频控都不调用模型', async () => {
    expect((await post(await seed('none'))).body?.code).toBe('STATE_CONFLICT');
    const id = await seed('match');
    setBreakdownCircuitReader(async () => ({
      circuit_enabled: true,
      daily_budget_usd: 15,
      spent_usd: 15,
    }));
    expect((await post(id)).body?.code).toBe('AI_CIRCUIT_OPEN');
    setBreakdownCircuitReader(null);
    state.limited = true;
    const fast = await post(id);
    expect(fast.status).toBe(429);
    expect(fast.body?.code).toBe('RATE_LIMITED');
    expect(keyOf(fast.body)).toBe('prep.too_fast');
    expect(fast.headers.get('retry-after')).toBe('9');
    expect(scenes).toEqual([]);
  });

  it('AC-09-17a POST /retry 202 返回跑完后的岗位卡，phase 为 done 或 awaiting_retry', async () => {
    const yaml = readFileSync(path.join(WEB, '../api/openapi.yaml'), 'utf8');
    const start = yaml.indexOf('operationId: retryJobCardStep');
    const slice = yaml.slice(start, yaml.indexOf('\n  /job-cards/{jobCardId}/questions:', start));
    expect(slice).toContain('phase 为 done 或 awaiting_retry');
    const id = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const ok = await post(id);
    expect(ok.status).toBe(202);
    expect(ok.body?.phase).toBe('done');
    state.mode = 'step2';
    const failed = await post(await seed('match'));
    expect(failed.status).toBe(202);
    expect(failed.body?.phase).toBe('awaiting_retry');
  });

  it('AC-09-1 别人的岗位卡重试此步返回 404，不调用模型也不改配额', async () => {
    const own = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const denied = await post(own, TOKEN_B);
    expect(denied.status).toBe(404);
    expect(denied.body?.code).toBe('NOT_FOUND');
    expect(scenes).toEqual([]);
    expect(usage()).toEqual({ used: 0, reserved: 1 });
    expect(await prepCardDb().repo.get(UID, own)).toMatchObject({
      step_status: { match: 'failed' },
    });
    expect(repo.usage.get(`${OTHER}:${DAY}`)).toBeUndefined();

    const foreign = await seed('match', OTHER);
    const swapped = await post(foreign);
    expect(swapped.status).toBe(404);
    expect(swapped.body?.code).toBe('NOT_FOUND');
    expect(await prepCardDb().repo.get(OTHER, foreign)).toMatchObject({
      step_status: { match: 'failed' },
    });
    expect(scenes).toEqual([]);
    expect(usage()).toEqual({ used: 0, reserved: 1 });
  });

  it('AC-09-17a jobprep 已用到上限减 1 时重试结算到上限，已在上限且没有预留时不另扣', async () => {
    const limit = 2;
    repo.quotaOverrides.set(UID, { jobprep_daily: limit });
    const below = await seed('match');
    charge(limit - 1, 0);
    expect(await repo.reserveQuota(UID, 'jobprep_daily', DAY)).toBe(true);
    expect(usage()).toEqual({ used: limit - 1, reserved: 1 });
    const settled = await post(below);
    expect(settled.status).toBe(202);
    expect(settled.body?.phase).toBe('done');
    expect(usage()).toEqual({ used: limit, reserved: 0 });

    const atLimit = await seed('match');
    const again = await post(atLimit);
    expect(again.status).toBe(202);
    expect(again.body?.phase).toBe('done');
    expect(again.body?.code).toBeUndefined();
    expect(usage()).toEqual({ used: limit, reserved: 0 });
    expect(scenes).toEqual(['job_match', 'job_plan', 'job_match', 'job_plan']);
  });

  it('AC-09-17a 同一张卡并发重试只结算 1 次 jobprep', async () => {
    const id = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    const [left, right] = await Promise.all([post(id), post(id)]);
    const statuses = [left.status, right.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);
    const denied = left.status === 409 ? left : right;
    expect(denied.body?.code).toBe('TASK_IN_PROGRESS');
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(scenes).toEqual(['job_match', 'job_plan']);
    expect(retryReservation(id)?.status).toBe('settled');
    const winner = left.status === 202 ? left : right;
    expect(winner.body).toMatchObject({
      phase: 'done',
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    });
  });

  it('AC-09-25 AC-09-43 AC-09-52 清空进程账本后同一 repo 仍保持每卡、每用户次数和受理日', async () => {
    state.mode = 'step3';
    const planId = await seed('plan');
    charge(1, 0);
    for (let i = 0; i < 3; i += 1) expect((await post(planId)).status).toBe(202);
    clearRetryLedger();
    expect(retryReservation(planId)).toBeNull();
    expect(repo.events.filter((ev) => ev.name === 'jd_analyze_step_retry')).toHaveLength(3);
    const cardDenied = await post(planId);
    expect(cardDenied.status).toBe(429);
    expect(scopeOf(cardDenied.body)).toBe('card');
    expect(
      repo.events.filter(
        (ev) => ev.name === 'jd_analyze_step_retry' && ev.props.job_card_id === planId,
      ),
    ).toHaveLength(3);
    expect(
      repo.usage.get(`${UID}:${DAY}`)?.some((item) => item.key.startsWith('job_step_retry')) ??
        false,
    ).toBe(false);
    repo.publicConfig.job_step_retry_user_daily = 3;
    const other = await seed('plan');
    clearRetryLedger();
    const userDenied = await post(other);
    expect(userDenied.status).toBe(429);
    expect(scopeOf(userDenied.body)).toBe('user');
    expect(repo.events.filter((ev) => ev.name === 'jd_analyze_step_retry')).toHaveLength(3);
    expect(scenes).toHaveLength(3);

    repo.publicConfig.job_step_retry_user_daily = 10;
    state.mode = 'step2';
    const matchId = await seed('match');
    await repo.reserveQuota(UID, 'jobprep_daily', DAY);
    expect((await post(matchId)).status).toBe(202);
    const saved = await repo.getJobprepRetryReservation(UID, matchId);
    expect(saved).toMatchObject({ quotaDate: DAY, status: 'reserved', phase: 'awaiting_retry' });
    const stored = prepCardDb().repo.rows.get(matchId);
    if (!stored) throw new Error('missing card');
    stored.updated_at = '2026-10-29T01:00:00.000Z';
    clearRetryLedger();
    expect(retryReservation(matchId)).toBeNull();
    state.now = DAY_END;
    const before = scenes.length;
    const expired = await post(matchId);
    expect(expired.status).toBe(409);
    expect(expired.body?.code).toBe('RETRY_EXPIRED');
    expect(usage()).toEqual({ used: 1, reserved: 0 });
    expect(retryReservation(matchId)?.releaseReason).toBe('retry_expired');
    expect(scenes).toHaveLength(before);
  });
});
