import { describe, expect, it } from 'vitest';
import type { components } from '@/api/generated/schema';
import { request } from '@/lib/api/client';
import { isJobCardInFlight } from '@/lib/api/hooks';
import { ApiError, resolveError } from '@/lib/errors';
import type { PrepCard } from '@/lib/prep/types';
import { endOfShanghaiDay, mockPrep } from '@/mocks/fe-a-prep';

type UploadFile = components['schemas']['UploadFile'];
const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
  });
}
async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}
async function breakdown(id: string, scenario?: string) {
  return request<PrepCard>('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: id },
    headers: scenario ? { 'x-mock-scenario': scenario } : undefined,
  });
}
async function retry(id: string) {
  return request<PrepCard>('post', '/job-cards/{jobCardId}/retry', { params: { jobCardId: id } });
}
async function upload(name = 'cv.txt', scenario?: string) {
  const fd = new FormData();
  fd.set('purpose', 'resume');
  fd.set('file', new File([RESUME], name, { type: 'text/plain' }));
  return request<UploadFile>('post', '/files', {
    body: fd,
    headers: scenario ? { 'x-mock-scenario': scenario } : undefined,
  });
}
function pinClock(start = '2026-10-23T01:00:00Z') {
  let now = Date.parse(start);
  mockPrep.setClock(() => now);
  return (ms: number) => {
    now += ms;
  };
}
async function caught(p: Promise<unknown>) {
  try {
    await p;
    throw new Error('expected error');
  } catch (e) {
    if (e instanceof Error && e.message === 'expected error') throw e;
    return e as ApiError;
  }
}

describe('面试准备 mock 配额与状态机', () => {
  it('AC-09-11 一分钟内第 3 次生成提示太频繁且不计次', async () => {
    const cards = [
      await create({ title: '甲' }),
      await create({ title: '乙' }),
      await create({ title: '丙' }),
    ];
    await breakdown(cards[0].id!);
    await breakdown(cards[1].id!);
    const e = await caught(breakdown(cards[2].id!));
    expect(e.status).toBe(429);
    expect(e.code).toBe('RATE_LIMITED');
    expect(resolveError(e, 'prep').key).toBe('prep.too_fast');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 2 });
    expect(mockPrep.reservation(cards[2].id!)).toBeNull();
  });

  it('AC-09-17a 步骤 2 失败保留预留，重试成功只结算 1 次', async () => {
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    const partial = await poll(card.id!);
    expect(partial.analyze_status).toBe('partial');
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    const held = mockPrep.reservation(card.id!);
    expect(held?.status).toBe('reserved');
    expect(held?.phase).toBe('awaiting_retry');
    expect(held?.expiresAt).toBe(endOfShanghaiDay(held!.acceptedAt));
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    await retry(card.id!);
    const done = await poll(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(done.phase).toBe('done');
    expect(done.step_status?.breakdown).toBe('ok');
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    expect(mockPrep.reservation(card.id!)?.status).toBe('settled');
  });

  it('AC-09-17a 配额已满时重试此步仍不返回额度用尽', async () => {
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    await poll(card.id!);
    mockPrep.setQuota({ used: 10, reserved: 1, limit: 10 });
    const again = await retry(card.id!);
    expect(again.phase).toBe('running');
    expect(mockPrep.quota().reserved).toBe(1);
  });

  it('AC-09-17a 步骤 1 失败释放预留且不扣次', async () => {
    const card = await create();
    await breakdown(card.id!, 'step1_fail');
    const failed = await poll(card.id!);
    expect(failed.analyze_status).toBe('failed');
    expect(failed.phase).toBe('failed');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    expect(mockPrep.reservation(card.id!)).toBeNull();
    expect(mockPrep.history(card.id!).some((r) => r.releaseReason === 'step1_failed')).toBe(true);
  });

  it('AC-09-17b 步骤 3 失败与重试不再改配额', async () => {
    const bump = pinClock();
    const card = await create();
    await breakdown(card.id!, 'step3_fail');
    const partial = await poll(card.id!);
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.step_status?.plan).toBe('failed');
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    expect(mockPrep.reservation(card.id!)?.status).toBe('settled');
    await retry(card.id!);
    const done = await poll(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });

    bump(61_000);
    mockPrep.stickyFail('plan');
    const card2 = await create({ title: '再失败' });
    await breakdown(card2.id!, 'step3_fail');
    await poll(card2.id!);
    const mid = mockPrep.quota();
    await retry(card2.id!);
    const again = await poll(card2.id!);
    expect(again.analyze_status).toBe('partial');
    expect(again.step_status?.plan).toBe('failed');
    expect(mockPrep.quota()).toMatchObject({ used: mid.used, reserved: mid.reserved });
  });

  it('AC-09-25 第 4 次重试此步达卡上限，重新生成仍计 1 次', async () => {
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    await poll(card.id!);
    mockPrep.setRetryCounts({ cardId: card.id!, card: 3 });
    const before = mockPrep.events().length;
    const e = await caught(retry(card.id!));
    expect(e.status).toBe(429);
    expect(e.code).toBe('RETRY_LIMIT');
    expect(e.details.scope).toBe('card');
    expect(resolveError(e, 'prep').key).toBe('prep.retry_limit_card');
    expect(
      mockPrep
        .events()
        .slice(before)
        .some((ev) => ev.name === 'jd_analyze_step_retry'),
    ).toBe(false);
    expect(mockPrep.events().some((ev) => ev.name === 'prep_retry_limit')).toBe(true);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    await breakdown(card.id!);
    const done = await poll(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
  });

  it('AC-09-25 跨日后重试次数归零', async () => {
    const bump = pinClock();
    const card = await create();
    await breakdown(card.id!, 'step3_fail');
    await poll(card.id!);
    mockPrep.setRetryCounts({ cardId: card.id!, card: 3, user: 9 });
    bump(24 * 60 * 60 * 1000);
    const again = await retry(card.id!);
    expect(again.phase).toBe('running');
    expect(mockPrep.retries(card.id!).card).toBe(1);
    expect(mockPrep.retries(card.id!).user).toBe(1);
  });

  it('AC-09-41 普通重传计次，J14 后第一次重新生成免费', async () => {
    const bump = pinClock();
    const first = await upload('a.txt');
    const card = await create({ resume_file_id: first.id });
    await breakdown(card.id!);
    await poll(card.id!);
    const used = mockPrep.quota().used;
    const second = await upload('b.txt');
    const updated = await request<PrepCard>('patch', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
      body: { resume_file_id: second.id },
    });
    expect(updated.notice).toBe('updated');
    expect(updated.analyze_status).toBe('ready');
    expect(mockPrep.quota().used).toBe(used);
    await breakdown(card.id!);
    const rerun = await poll(card.id!);
    expect(rerun.match?.basis).toBe('resume');
    expect(rerun.match?.score).toBe(86);
    expect(mockPrep.quota().used).toBe(used + 1);

    bump(61_000);
    const redacted = await fetch('http://localhost/api/v1/files', {
      method: 'POST',
      headers: { 'x-mock-scenario': 'redact_failed', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(redacted.status).toBe(201);
    expect(await redacted.json()).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
    });
    const card2 = await create({ title: '脱敏失败卡' });
    expect(card2.notice).toBe('redact_failed');
    expect(card2.redact_status).toBe('failed');
    const third = await upload('c.txt');
    const free = await request<PrepCard>('patch', '/job-cards/{jobCardId}', {
      params: { jobCardId: card2.id! },
      body: { resume_file_id: third.id },
    });
    expect(free.notice).toBe('updated_free');
    const beforeFree = mockPrep.quota().used;
    await breakdown(card2.id!);
    const freed = await poll(card2.id!);
    expect(freed.j14_free_regen_used).toBe(true);
    expect(freed.match?.score).toBe(86);
    expect(mockPrep.quota().used).toBe(beforeFree);
    expect(mockPrep.events().some((ev) => ev.name === 'j14_free_regen_used')).toBe(true);

    mockPrep.setNotice(card2.id!, 'redact_failed');
    const fourth = await upload('d.txt');
    const paid = await request<PrepCard>('patch', '/job-cards/{jobCardId}', {
      params: { jobCardId: card2.id! },
      body: { resume_file_id: fourth.id },
    });
    expect(paid.notice).toBe('updated');
    await breakdown(card2.id!);
    await poll(card2.id!);
    expect(mockPrep.quota().used).toBe(beforeFree + 1);
    expect(JSON.stringify(mockPrep.events())).not.toContain(RESUME);
  });

  it('AC-09-32 脱敏失败的解析按无简历计 1 次，响应 redact_status=failed', async () => {
    const card = await create({ title: '脱敏失败解析' });
    const started = await breakdown(card.id!, 'redact_failed');
    expect(started.redact_status).toBe('failed');
    expect(started.notice).toBe('redact_failed');
    expect(started.has_resume).toBe(false);
    const done = await poll(card.id!);
    expect(done.analyze_status).toBe('ready');
    expect(done.match?.basis).toBe('none');
    expect(done.match?.score).toBeNull();
    expect(done.redact_status).toBe('failed');
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
  });

  it('AC-09-43 用户当日重试达 10 次后返回 scope=user', async () => {
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    await poll(card.id!);
    mockPrep.setRetryCounts({ user: 10 });
    const before = mockPrep.events().filter((ev) => ev.name === 'jd_analyze_step_retry').length;
    const e = await caught(retry(card.id!));
    expect(e.status).toBe(429);
    expect(e.details.scope).toBe('user');
    expect(resolveError(e, 'prep').key).toBe('prep.retry_limit_user');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    expect(mockPrep.events().filter((ev) => ev.name === 'jd_analyze_step_retry').length).toBe(
      before,
    );
  });

  it('AC-09-47 删卡保留共享简历，删简历清空正文但保留各卡快照', async () => {
    const file = await upload('shared.txt');
    const a = await create({ title: 'A', resume_file_id: file.id });
    const b = await create({ title: 'B', resume_file_id: file.id });
    await breakdown(b.id!);
    const ready = await poll(b.id!);
    const snapA = mockPrep.snapshot(a.id!);
    const snapB = mockPrep.snapshot(b.id!);
    expect(snapA).toBe(RESUME);
    expect(snapB).toBe(snapA);
    const analysis = JSON.stringify(ready.breakdown);
    await request('delete', '/job-cards/{jobCardId}', { params: { jobCardId: a.id! } });
    await expect(
      request('get', '/job-cards/{jobCardId}', { params: { jobCardId: a.id! } }),
    ).rejects.toMatchObject({ status: 404 });
    const bKept = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: b.id! },
    });
    expect(JSON.stringify(bKept.breakdown)).toBe(analysis);
    expect(bKept.resume_file_id).toBe(file.id);
    expect(mockPrep.file(file.id!)?.resume_text_redacted).toBe(RESUME);
    const c = await create({ title: 'C', resume_file_id: file.id });
    await request('delete', '/files/{fileId}', { params: { fileId: file.id! } });
    await request('delete', '/files/{fileId}', { params: { fileId: file.id! } });
    const stored = mockPrep.file(file.id!);
    expect(stored?.resume_text_redacted).toBeNull();
    expect(stored?.file_deleted_at).toBeTruthy();
    expect(stored?.resume_deleted_at).toBeTruthy();
    const b2 = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: b.id! },
    });
    const c2 = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: c.id! },
    });
    expect(b2.resume_file_id).toBeNull();
    expect(c2.resume_file_id).toBeNull();
    expect(mockPrep.snapshot(b.id!)).toBe(snapB);
    expect(mockPrep.snapshot(c.id!)).toBe(snapB);
    expect(JSON.stringify(b2.breakdown)).toBe(analysis);
    expect(file).toMatchObject({
      filename: 'shared.txt',
      purpose: 'resume',
      redact_status: 'ok',
    });
    expect(typeof file.id).toBe('string');
    const cfg = await request<{
      job_cards_max: number;
      resume_files_max: number;
      resume_files?: unknown;
    }>('get', '/config/public');
    expect(Number.isInteger(cfg.job_cards_max)).toBe(true);
    expect(Number.isInteger(cfg.resume_files_max)).toBe(true);
    expect(cfg.resume_files).toBeUndefined();
    expect(mockPrep.file(file.id!)?.id).toBe(file.id);
  });

  it('AC-09-51 同卡再解析 409，不同卡可以并行', async () => {
    const bump = pinClock();
    const a = await create({ title: 'A' });
    const b = await create({ title: 'B' });
    await breakdown(a.id!);
    await breakdown(b.id!);
    expect(mockPrep.quota().reserved).toBe(2);
    bump(61_000);
    const e = await caught(breakdown(a.id!));
    expect(e.status).toBe(409);
    expect(e.code).toBe('TASK_IN_PROGRESS');
    expect(resolveError(e, 'prep').key).toBe('prep.task_in_progress');
    expect(mockPrep.quota().reserved).toBe(2);
  });

  it('AC-09-52 受理日过后重试此步过期并释放预留', async () => {
    const bump = pinClock();
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    await poll(card.id!);
    const held = mockPrep.reservation(card.id!);
    bump(held!.expiresAt - Date.parse('2026-10-23T01:00:00Z') + 1000);
    const e = await caught(retry(card.id!));
    expect(e.status).toBe(409);
    expect(e.code).toBe('RETRY_EXPIRED');
    expect(resolveError(e, 'prep').key).toBe('prep.retry_expired');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    expect(mockPrep.reservation(card.id!)).toBeNull();
    expect(mockPrep.history(card.id!).some((r) => r.releaseReason === 'expired')).toBe(true);
    const latest = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(latest.notice).toBe('retry_expired');
    expect(latest.phase).toBe('failed');
  });

  it('AC-09-53 重新生成换新预留，额度不够则回滚，生成中返回 409', async () => {
    const bump = pinClock();
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    await poll(card.id!);
    const old = mockPrep.reservation(card.id!);
    await breakdown(card.id!);
    const neu = mockPrep.reservation(card.id!);
    expect(neu?.status).toBe('reserved');
    expect(neu?.taskId).not.toBe(old?.taskId);
    expect(
      mockPrep
        .history(card.id!)
        .some((r) => r.taskId === old?.taskId && r.releaseReason === 'user_regenerate'),
    ).toBe(true);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });

    bump(61_000);
    const cardB = await create({ title: '回滚' });
    await breakdown(cardB.id!, 'step2_fail');
    await poll(cardB.id!);
    const kept = mockPrep.reservation(cardB.id!);
    mockPrep.setQuota({ used: 10, reserved: 1, limit: 10 });
    const denied = await caught(breakdown(cardB.id!));
    expect(denied.status).toBe(429);
    expect(denied.code).toBe('QUOTA_EXCEEDED');
    expect(resolveError(denied, 'prep', { 功能: '岗位解析' }).key).toBe('quota.exhausted');
    expect(mockPrep.reservation(cardB.id!)?.taskId).toBe(kept?.taskId);
    expect(mockPrep.reservation(cardB.id!)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
    });
    bump(61_000);
    const again = await retry(cardB.id!);
    expect(again.phase).toBe('running');

    bump(61_000);
    mockPrep.setQuota({ used: 0, reserved: 0, limit: 10 });
    const cardC = await create({ title: '进行中' });
    await breakdown(cardC.id!);
    const busy = await caught(breakdown(cardC.id!));
    expect(busy.status).toBe(409);
    expect(busy.code).toBe('TASK_IN_PROGRESS');
    expect(mockPrep.reservation(cardC.id!)?.status).toBe('reserved');
    expect(mockPrep.quota().used).toBe(0);
  });
});
