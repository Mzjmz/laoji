/**
 * AC-16-8（PRD v2.7）：日配额用尽、每卡重试耗尽、每用户重试耗尽分开触发。
 * 未达每卡、每用户上限时不返回 429。
 * 服务端 429 的 code 与 details 须让现有 resolveError 选中 S36 / J16a / J16b。
 * 文案 key 只用附录 F 已有项。不重测前端对照表。
 * 路由按 openapi generateJobCardAnalysis / retryJobCardStep。不调用真实模型。
 * 重试次数与 retry.ts 相同：上海当日 jd_analyze_step_retry 事件行。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiErrorBody } from '@/lib/errors';
import { resolveError } from '@/lib/errors';
import { shanghaiDate, shanghaiDayEnd } from '@/server/kb/clock';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import { clearRetryLedger } from '@/server/prep/retry';
import { TEST_CONFIG_KEYS } from '@/server/testConfig/keys';
import { UID, clock } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const DATE = '2026-10-28';
const CARD = '33333333-3333-4333-8333-333333333333';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];

beforeEach(() => {
  setPrepCardDb(null);
  setMatchCards(null);
  clearRetryLedger();
});

type Post = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

type Action = 'breakdown' | 'retry';

function exhaustJobprep() {
  st.repo.usage.set(`${UID}:${DATE}`, [{ key: 'jobprep_daily', used: 10, reserved: 0 }]);
}

/** 与 retry.ts 的 limitOf 相同：正式配置缺省时用 job_step_retry_* 的代码默认。 */
function pinRetryLimits() {
  const card = TEST_CONFIG_KEYS.job_step_retry_daily.default;
  const user = TEST_CONFIG_KEYS.job_step_retry_user_daily.default;
  if (typeof card !== 'number' || typeof user !== 'number') throw new Error('retry limits');
  st.repo.publicConfig.job_step_retry_daily = card;
  st.repo.publicConfig.job_step_retry_user_daily = user;
  return { card, user };
}

/** 上海当日窗口，与 retry.ts shanghaiWindow 一致。 */
function sameDayStamp() {
  const day = shanghaiDate(clock.now());
  const until = shanghaiDayEnd(day);
  const since = new Date(Date.parse(until) - 86400000).toISOString();
  return { since, until, at: clock.now().toISOString() };
}

/** 失败步：analyze_status=partial。卡写在路由使用的 prepCardDb，次数写在 st.repo。 */
async function failedStepCard() {
  const db = prepCardDb();
  const row = await db.repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
  await db.repo.applyBreakdown(UID, row.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills: SKILLS },
  });
  await db.repo.applyMatch(UID, row.id, {
    step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    match_json: null,
    match_score: null,
    match_basis: null,
    confidence: null,
    last_error: 'prep.failed',
  });
  return row.id;
}

async function fillSameDayRetries(jobCardId: string, count: number) {
  const { at } = sameDayStamp();
  await st.repo.insertEvents(
    Array.from({ length: count }, () => ({
      user_id: UID,
      anon_id: null,
      name: 'jd_analyze_step_retry',
      props: { step: 'match', job_card_id: jobCardId },
      page: null,
      client_ts: null,
      created_at: at,
    })),
  );
}

function viewOf(body: Record<string, unknown> | null) {
  const code = body?.code;
  const raw = body?.details;
  const details =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return resolveError(
    {
      code: (typeof code === 'string' ? code : 'INTERNAL_ERROR') as ApiErrorBody['code'],
      message: typeof body?.message === 'string' ? body.message : '',
      details,
    },
    'prep',
    { 功能: '岗位解析' },
  );
}

async function postAction(action: Action, jobCardId: string) {
  const rel = path.join('app', 'api', 'v1', 'job-cards', '[jobCardId]', action, 'route.ts');
  const file = path.join(SRC, rel);
  expect(existsSync(file), `AC-16-8: 缺少 ${rel}`).toBe(true);
  const mod = (await import(pathToFileURL(file).href)) as { POST?: Post };
  expect(typeof mod.POST, `AC-16-8: ${rel} 没有 POST`).toBe('function');
  return call(mod.POST as Post, 'POST', {
    params: { jobCardId },
    path: `/job-cards/${jobCardId}/${action}`,
    body: {},
  });
}

describe('AC-16-8 日配额、重试上限与未达上限', () => {
  it('AC-16-8: 日配额用尽应返回 429 QUOTA_EXCEEDED，details 让前端选 S36（quota.exhausted）', async () => {
    exhaustJobprep();
    const before = st.llm.calls;
    const res = await postAction('breakdown', CARD);
    expect(res.status).toBe(429);
    expect(res.body?.code).toBe('QUOTA_EXCEEDED');
    const view = viewOf(res.body);
    expect(view.key).toBe('quota.exhausted');
    expect(view.cell).toBe('S36、prep S36、J25（确认后已满）');
    expect(st.llm.calls).toBe(before);
  });

  it('AC-16-8: 每卡重试耗尽应返回 429 RETRY_LIMIT，details.scope=card，前端选 J16a（prep.retry_limit_card）。BASE 没有 POST /job-cards/{jobCardId}/retry', async () => {
    const limits = pinRetryLimits();
    const id = await failedStepCard();
    await fillSameDayRetries(id, limits.card);
    const { since, until } = sameDayStamp();
    expect(await st.repo.countJdAnalyzeStepRetries(UID, since, until, id)).toBe(limits.card);
    const before = st.llm.calls;
    const res = await postAction('retry', id);
    expect(res.status).toBe(429);
    expect(res.body?.code).toBe('RETRY_LIMIT');
    const details = (res.body?.details ?? {}) as Record<string, unknown>;
    expect(details.scope).toBe('card');
    const view = viewOf(res.body);
    expect(view.key).toBe('prep.retry_limit_card');
    expect(view.cell).toBe('J16a');
    expect(st.llm.calls).toBe(before);
  });

  it('AC-16-8: 每用户重试耗尽应返回 429 RETRY_LIMIT，details.scope=user，前端选 J16b（prep.retry_limit_user）。BASE 没有 POST /job-cards/{jobCardId}/retry', async () => {
    const limits = pinRetryLimits();
    const other = await failedStepCard();
    const id = await failedStepCard();
    await fillSameDayRetries(other, limits.user);
    const { since, until } = sameDayStamp();
    expect(await st.repo.countJdAnalyzeStepRetries(UID, since, until, id)).toBeLessThan(
      limits.card,
    );
    expect(await st.repo.countJdAnalyzeStepRetries(UID, since, until)).toBe(limits.user);
    const before = st.llm.calls;
    const res = await postAction('retry', id);
    expect(res.status).toBe(429);
    expect(res.body?.code).toBe('RETRY_LIMIT');
    const details = (res.body?.details ?? {}) as Record<string, unknown>;
    expect(details.scope).toBe('user');
    const view = viewOf(res.body);
    expect(view.key).toBe('prep.retry_limit_user');
    expect(view.cell).toBe('J16b');
    expect(st.llm.calls).toBe(before);
  });

  it('AC-16-8: 未达每卡与每用户重试上限时不返回 429', async () => {
    const limits = pinRetryLimits();
    const id = await failedStepCard();
    const below = limits.card - 1;
    await fillSameDayRetries(id, below);
    const { since, until } = sameDayStamp();
    expect(await st.repo.countJdAnalyzeStepRetries(UID, since, until, id)).toBe(below);
    expect(await st.repo.countJdAnalyzeStepRetries(UID, since, until)).toBeLessThan(limits.user);
    const res = await postAction('retry', id);
    expect(res.status).toBe(202);
    expect(res.status).not.toBe(429);
    expect(res.body?.code).not.toBe('RETRY_LIMIT');
  });
});
