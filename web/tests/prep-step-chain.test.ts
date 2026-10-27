/**
 * AC-09-40，直接调用 src/mocks/handlers.ts。
 * server.use(handlers) 把该文件排到 fe-a-prep 之前；默认列表里 prepHandlers 会先抢走岗位卡。
 * prep-mock.test.ts 的 AC-09-17a / AC-09-17b 已覆盖 mockPrep 的预留、结算和步骤 3 不再改配额。
 * 这里不重复那些断言，只锁 handlers.ts 自己的步骤链和 jobprep 计次。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { isJobCardInFlight, type JobCard, type Quota } from '@/lib/api/hooks';
import { handlers, resetMockState } from '@/mocks/handlers';
import { server } from '@/mocks/node';

const BASE = 'http://localhost/api/v1';

beforeEach(() => {
  resetMockState();
  server.use(...handlers);
});

async function post(path: string, scenario?: string) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: scenario ? { 'x-mock-scenario': scenario } : {},
    body: '{}',
  });
  return { status: res.status, card: (await res.json()) as JobCard };
}

async function getCard(id: string) {
  const res = await fetch(`${BASE}/job-cards/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as JobCard;
}

/** handlers.ts 的 GET /quota 是 fixtures 静态桩。fe-a-prep 在计次后会改掉 used。 */
async function jobprepUsed() {
  const res = await fetch(`${BASE}/quota`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as Quota;
  const used = body.items?.find((row) => row.key === 'jobprep_daily')?.used;
  if (used == null) throw new Error('GET /quota missing jobprep_daily.used');
  return used;
}

async function drain(id: string) {
  const snaps: { card: JobCard; used: number }[] = [];
  for (let i = 0; i < 12; i++) {
    const card = await getCard(id);
    snaps.push({ card, used: await jobprepUsed() });
    if (!isJobCardInFlight(card)) return snaps;
  }
  throw new Error(`still in flight: ${JSON.stringify(snaps.at(-1)?.card.step_status)}`);
}

/** 空 body 能建成桩卡，说明命中的是 handlers.ts，不是会校验 JD 的 fe-a-prep。 */
async function createOnHandlers() {
  const created = await post('/job-cards');
  expect(created.status).toBe(201);
  expect(created.card.title).toBe('大数据开发工程师');
  expect(created.card.jd_text).toBe('（mock JD）');
  expect(created.card.id).toBeTruthy();
  return created.card.id!;
}

describe('AC-09-40 handlers.ts 步骤链', () => {
  it('AC-09-40(a) step2_fail：plan=skipped 且从未 running，analyze_status=partial，本轮计 0 次', async () => {
    const before = await jobprepUsed();
    const id = await createOnHandlers();
    const accepted = await post(`/job-cards/${id}/breakdown`, 'step2_fail');
    expect(accepted.status).toBe(202);
    expect(await jobprepUsed()).toBe(before);

    const snaps = await drain(id);
    const plans = snaps.map((s) => s.card.step_status?.plan);
    const last = snaps.at(-1)!;
    expect(plans).toContain('pending');
    expect(plans.some((p) => p === 'running' || p === 'ok')).toBe(false);
    expect(last.card.analyze_status).toBe('partial');
    expect(last.card.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    expect(snaps.every((s) => s.used === before)).toBe(true);
  });

  it('AC-09-40(b) step3_fail：步骤 1、2 ok，plan=failed，analyze_status=partial', async () => {
    const id = await createOnHandlers();
    const accepted = await post(`/job-cards/${id}/breakdown`, 'step3_fail');
    expect(accepted.status).toBe(202);
    const snaps = await drain(id);
    const last = snaps.at(-1)!;
    expect(snaps.some((s) => s.card.step_status?.plan === 'running')).toBe(true);
    expect(last.card.analyze_status).toBe('partial');
    expect(last.card.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'failed' });
  });

  // DEFECT: handlers.ts 的 GET /quota 固定 jobprep_daily.used=2，步骤 1、2 ok 后不结算 +1。
  // 步骤 3 失败因此看不出「本轮已计的 1 次不退」，重试步骤 3 也看不出「不再增加」。
  it.fails('AC-09-40(b): 步骤 1、2 ok 后已计 1 次，步骤 3 失败不退、重试不再增加', async () => {
    const before = await jobprepUsed();
    const id = await createOnHandlers();
    await post(`/job-cards/${id}/breakdown`, 'step3_fail');
    const snaps = await drain(id);
    const step2Ok = snaps.find((s) => s.card.step_status?.match === 'ok');
    expect(step2Ok).toBeTruthy();
    expect(step2Ok!.used).toBe(before + 1);
    const partial = snaps.at(-1)!;
    expect(partial.card.analyze_status).toBe('partial');
    expect(partial.card.step_status?.plan).toBe('failed');
    expect(partial.used).toBe(before + 1);

    const retried = await post(`/job-cards/${id}/retry`);
    expect(retried.status).toBe(202);
    const after = await drain(id);
    const done = after.at(-1)!;
    expect(done.card.analyze_status).toBe('ready');
    expect(done.card.step_status?.plan).toBe('ok');
    expect(done.used).toBe(before + 1);
  });

  it('AC-09-40(c) 重试步骤 2 成功后自动跑步骤 3 至 ready', async () => {
    const id = await createOnHandlers();
    await post(`/job-cards/${id}/breakdown`, 'step2_fail');
    const failed = await drain(id);
    expect(failed.at(-1)?.card.step_status?.plan).toBe('skipped');

    const retried = await post(`/job-cards/${id}/retry`);
    expect(retried.status).toBe(202);
    expect(retried.card.step_status).toEqual({
      breakdown: 'ok',
      match: 'pending',
      plan: 'pending',
    });
    const snaps = await drain(id);
    expect(snaps.some((s) => s.card.step_status?.plan === 'running')).toBe(true);
    const done = snaps.at(-1)!;
    expect(done.card.analyze_status).toBe('ready');
    expect(done.card.phase).toBe('done');
    expect(done.card.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
  });

  // DEFECT: handlers.ts 重试步骤 2 成功并自动跑完步骤 3 时不把 jobprep_daily.used +1，无法观察「此时计 1 次且不重复计」。
  it.fails('AC-09-40(c): 重试步骤 2 成功时计本轮 1 次，步骤 3 完成不重复计', async () => {
    const before = await jobprepUsed();
    const id = await createOnHandlers();
    await post(`/job-cards/${id}/breakdown`, 'step2_fail');
    const failed = await drain(id);
    expect(failed.at(-1)?.card.analyze_status).toBe('partial');
    expect(failed.every((s) => s.used === before)).toBe(true);

    const retried = await post(`/job-cards/${id}/retry`);
    expect(retried.status).toBe(202);
    const snaps = await drain(id);
    const step2Ok = snaps.find((s) => s.card.step_status?.match === 'ok');
    expect(step2Ok).toBeTruthy();
    expect(step2Ok!.card.step_status?.plan).not.toBe('ok');
    expect(step2Ok!.used).toBe(before + 1);
    const done = snaps.at(-1)!;
    expect(done.card.analyze_status).toBe('ready');
    expect(done.card.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(done.used).toBe(before + 1);
  });
});
