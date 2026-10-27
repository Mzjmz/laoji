/**
 * AC-09-41 / AC-G-17 的 mock 缺口。
 * prep-mock 只覆盖一轮，并用 setNotice 假装第二次 J14。
 * pre-model-guard 的 AC-G-17 是发送前兜底，不覆盖重传计次。
 * 这里锁普通重传、J14 后免费一次、多轮之后按正常配额。文案只用附录 F 已有 key。
 */
import { describe, expect, it } from 'vitest';
import type { components } from '@/api/generated/schema';
import { request } from '@/lib/api/client';
import { isJobCardInFlight } from '@/lib/api/hooks';
import { ApiError } from '@/lib/errors';
import { hasKey, t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

type UploadFile = components['schemas']['UploadFile'];

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

function text(mark: string) {
  return `熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。MARK-${mark}`;
}

function expectCopy(card: PrepCard, kind: 'updated' | 'updated_free') {
  expect(card.notice).toBe(kind);
  const key = kind === 'updated' ? 'prep.resume_updated' : 'prep.resume_updated_free';
  expect(hasKey(key)).toBe(true);
  expect(t(key)).not.toBe(t('common.error'));
}

function resumeRef(card: PrepCard) {
  for (const skill of card.match?.skills ?? []) {
    for (const ev of skill.evidence ?? []) {
      if (ev.type === 'resume') return ev.ref_id ?? null;
    }
  }
  return null;
}

function j14Events(cardId?: string) {
  return mockPrep.events().filter((ev) => {
    if (ev.name !== 'j14_free_regen_used') return false;
    return cardId ? ev.props.job_card_id === cardId : true;
  });
}

function pinClock(start = '2026-10-23T01:00:00Z') {
  let now = Date.parse(start);
  mockPrep.setClock(() => now);
  return (ms: number) => {
    now += ms;
  };
}

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
  });
}

async function getCard(id: string) {
  return request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await getCard(id);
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

async function upload(name: string, body: string) {
  const fd = new FormData();
  fd.set('purpose', 'resume');
  fd.set('file', new File([body], name, { type: 'text/plain' }));
  return request<UploadFile>('post', '/files', { body: fd });
}

async function uploadJ14() {
  return request<UploadFile>('post', '/files', {
    body: {},
    headers: { 'x-mock-scenario': 'redact_failed' },
  });
}

async function patchResume(id: string, fileId: string) {
  return request<PrepCard>('patch', '/job-cards/{jobCardId}', {
    params: { jobCardId: id },
    body: { resume_file_id: fileId },
  });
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

/** 重新生成。免费路径不新开预留；计次路径预留 1，轮询结束后结算 1。 */
async function regen(id: string, bump: (ms: number) => void, free: boolean) {
  bump(61_000);
  const before = mockPrep.quota().used;
  const started = await breakdown(id);
  expect(started.phase).toBe('running');
  expect(started.notice ?? null).toBeNull();
  if (free) {
    expect(started.j14_free_regen_used).toBe(true);
    expect(mockPrep.quota()).toMatchObject({ used: before, reserved: 0 });
    expect(mockPrep.reservation(id)?.status ?? null).not.toBe('reserved');
  } else {
    expect(mockPrep.quota()).toMatchObject({ used: before, reserved: 1 });
    expect(mockPrep.reservation(id)).toMatchObject({ status: 'reserved', charged: true });
  }
  const done = await poll(id);
  expect(done.analyze_status).toBe('ready');
  expect(done.phase).toBe('done');
  expect(mockPrep.quota()).toMatchObject({ used: free ? before : before + 1, reserved: 0 });
  if (!free) expect(mockPrep.reservation(id)?.status).toBe('settled');
  return done;
}

/** J14 失败上传再成功重传。两次都不改配额、不加埋点、不启动解析。 */
async function j14ThenResume(id: string, name: string, body: string) {
  const quota = mockPrep.quota();
  const events = mockPrep.events().length;
  const failed = await uploadJ14();
  const blocked = await patchResume(id, failed.id!);
  expect(blocked.notice).toBe('redact_failed');
  expect(blocked.has_resume).toBe(false);
  expect(blocked.resume_file_id ?? null).toBeNull();
  expect(blocked.redact_status).toBe('failed');
  expect(blocked.phase).not.toBe('running');
  expect(isJobCardInFlight(blocked)).toBe(false);
  expect(mockPrep.quota()).toMatchObject({ used: quota.used, reserved: quota.reserved });
  const file = await upload(name, body);
  const updated = await patchResume(id, file.id!);
  expect(updated.resume_file_id).toBe(file.id);
  expect(updated.has_resume).toBe(true);
  expect(updated.redact_status).toBe('ok');
  expect(updated.stale).toBe(true);
  expect(updated.phase).not.toBe('running');
  expect(updated.analyze_status).not.toBe('generating');
  expect(mockPrep.snapshot(id)).toBe(body);
  expect(mockPrep.quota()).toMatchObject({ used: quota.used, reserved: quota.reserved });
  expect(mockPrep.events().length).toBe(events);
  const quiet = await getCard(id);
  expect(quiet.analyze_status).toBe(updated.analyze_status);
  expect(quiet.phase).toBe(updated.phase);
  expect(isJobCardInFlight(quiet)).toBe(false);
  return updated;
}

describe('简历重传与 J14 免费重新生成', () => {
  it('AC-09-41 普通重传不扣次、不预留、不自动重跑，显示 prep.resume_updated，重新生成计 1 次', async () => {
    const bump = pinClock();
    const first = await upload('a.txt', text('A'));
    const card = await create({ resume_file_id: first.id });
    const ready = await regen(card.id!, bump, false);
    expect(ready.j14_free_regen_used).toBe(false);
    expect(ready.match).toMatchObject({ basis: 'resume', score: 86 });
    expect(resumeRef(ready)).toBe(first.id);

    const events = mockPrep.events().length;
    const second = await upload('b.txt', text('B'));
    const patched = await patchResume(card.id!, second.id!);
    expectCopy(patched, 'updated');
    expect(patched.j14_free_regen_used).toBe(false);
    expect(patched.stale).toBe(true);
    expect(patched.has_resume).toBe(true);
    expect(resumeRef(patched)).toBe(first.id);
    expect(patched.match_score).toBe(86);
    expect(mockPrep.snapshot(card.id!)).toBe(text('B'));
    expect(mockPrep.events().length).toBe(events);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });
    expect(mockPrep.reservation(card.id!)?.status).toBe('settled');
    const quiet = await getCard(card.id!);
    expect(quiet.phase).toBe('done');
    expect(quiet.analyze_status).toBe('ready');
    expect(isJobCardInFlight(quiet)).toBe(false);
    expect(resumeRef(quiet)).toBe(first.id);

    const again = await regen(card.id!, bump, false);
    expect(again.j14_free_regen_used).toBe(false);
    expect(again.match).toMatchObject({ basis: 'resume', score: 86 });
    expect(resumeRef(again)).toBe(second.id);
    expect(mockPrep.snapshot(card.id!)).toBe(text('B'));
    expect(j14Events()).toEqual([]);
    expect(JSON.stringify(mockPrep.events())).not.toContain('MARK-');
  });

  it('AC-09-41 J14 后重传显示 prep.resume_updated_free，第一次重新生成免费，第二次计 1 次', async () => {
    const bump = pinClock();
    const first = await upload('a.txt', text('A'));
    const card = await create({ resume_file_id: first.id });
    await regen(card.id!, bump, false);

    const updated = await j14ThenResume(card.id!, 'b.txt', text('B'));
    expectCopy(updated, 'updated_free');
    expect(updated.j14_free_regen_used).toBe(false);
    expect(updated.phase).toBe('done');
    expect(updated.analyze_status).toBe('ready');
    expect(resumeRef(updated)).toBe(first.id);
    expect(mockPrep.quota()).toMatchObject({ used: 1, reserved: 0 });

    const freed = await regen(card.id!, bump, true);
    expect(freed.j14_free_regen_used).toBe(true);
    expect(freed.match).toMatchObject({ basis: 'resume', score: 86 });
    expect(resumeRef(freed)).toBe(updated.resume_file_id);
    expect(mockPrep.snapshot(card.id!)).toBe(text('B'));
    expect(j14Events(card.id!)).toEqual([
      { name: 'j14_free_regen_used', props: { job_card_id: card.id } },
    ]);

    const paid = await regen(card.id!, bump, false);
    expect(paid.j14_free_regen_used).toBe(true);
    expect(paid.match).toMatchObject({ basis: 'resume', score: 86 });
    expect(mockPrep.quota()).toMatchObject({ used: 2, reserved: 0 });
    expect(j14Events(card.id!)).toHaveLength(1);
    expect(JSON.stringify(mockPrep.events())).not.toContain('MARK-');
  });

  it('AC-09-41 AC-G-17 同一卡反复 J14→重传→J14，每次重传不扣次，免费重新生成只生效一次', async () => {
    const bump = pinClock();
    const first = await upload('base.txt', text('BASE'));
    const card = await create({ resume_file_id: first.id });
    let scored = first.id!;
    await regen(card.id!, bump, false);

    for (let round = 1; round <= 3; round++) {
      const free = round === 1;
      const updated = await j14ThenResume(card.id!, `r${round}.txt`, text(`R${round}`));
      expectCopy(updated, free ? 'updated_free' : 'updated');
      expect(updated.j14_free_regen_used).toBe(!free);
      expect(updated.phase).toBe('done');
      expect(updated.analyze_status).toBe('ready');
      expect(resumeRef(updated)).toBe(scored);
      expect(updated.match_score).toBe(86);
      const done = await regen(card.id!, bump, free);
      expect(done.j14_free_regen_used).toBe(true);
      expect(done.match).toMatchObject({ basis: 'resume', score: 86 });
      expect(resumeRef(done)).toBe(updated.resume_file_id);
      expect(mockPrep.snapshot(card.id!)).toBe(text(`R${round}`));
      expect(j14Events(card.id!)).toHaveLength(1);
      scored = updated.resume_file_id!;
    }
    expect(mockPrep.quota()).toMatchObject({ used: 3, reserved: 0 });
    expect(JSON.stringify(mockPrep.events())).not.toContain('MARK-');
  });

  it('AC-G-17 一张卡用掉免费重新生成后，另一张卡的第一次仍然免费', async () => {
    const bump = pinClock();
    const aFile = await upload('a.txt', text('A'));
    const a = await create({ title: '甲', resume_file_id: aFile.id });
    await regen(a.id!, bump, false);
    const bFile = await upload('b.txt', text('B'));
    const b = await create({ title: '乙', resume_file_id: bFile.id });
    await regen(b.id!, bump, false);
    expect(mockPrep.quota()).toMatchObject({ used: 2, reserved: 0 });

    const aNext = await j14ThenResume(a.id!, 'a2.txt', text('A2'));
    const bNext = await j14ThenResume(b.id!, 'b2.txt', text('B2'));
    expectCopy(aNext, 'updated_free');
    expectCopy(bNext, 'updated_free');
    expect(aNext.j14_free_regen_used).toBe(false);
    expect(bNext.j14_free_regen_used).toBe(false);

    const aDone = await regen(a.id!, bump, true);
    expect(aDone.j14_free_regen_used).toBe(true);
    expect(resumeRef(aDone)).toBe(aNext.resume_file_id);
    const bStill = await getCard(b.id!);
    expectCopy(bStill, 'updated_free');
    expect(bStill.j14_free_regen_used).toBe(false);
    const bDone = await regen(b.id!, bump, true);
    expect(bDone.j14_free_regen_used).toBe(true);
    expect(resumeRef(bDone)).toBe(bNext.resume_file_id);
    expect(mockPrep.quota()).toMatchObject({ used: 2, reserved: 0 });
    expect(j14Events(a.id!)).toHaveLength(1);
    expect(j14Events(b.id!)).toHaveLength(1);
  });

  it('AC-09-41 额度用尽时 J14 第一次重新生成仍免费，下一次按正常配额拒绝', async () => {
    const bump = pinClock();
    const file = await upload('q.txt', text('Q'));
    const card = await create({ resume_file_id: file.id });
    await regen(card.id!, bump, false);
    const updated = await j14ThenResume(card.id!, 'q2.txt', text('Q2'));
    expectCopy(updated, 'updated_free');
    mockPrep.setQuota({ used: 10, reserved: 0, limit: 10 });

    const freed = await regen(card.id!, bump, true);
    expect(freed.j14_free_regen_used).toBe(true);
    expect(resumeRef(freed)).toBe(updated.resume_file_id);
    expect(mockPrep.quota()).toMatchObject({ used: 10, reserved: 0, limit: 10 });

    bump(61_000);
    const denied = await caught(breakdown(card.id!));
    expect(denied.status).toBe(429);
    expect(denied.code).toBe('QUOTA_EXCEEDED');
    expect(denied.details.key).toBe('jobprep_daily');
    expect(mockPrep.quota()).toMatchObject({ used: 10, reserved: 0 });
    expect(j14Events(card.id!)).toHaveLength(1);
    const stayed = await getCard(card.id!);
    expect(stayed.phase).toBe('done');
    expect(stayed.analyze_status).toBe('ready');
  });

  it('AC-09-41 失败步尚未结算的预留，在 J14 免费重新生成时释放且不扣次', async () => {
    const bump = pinClock();
    const card = await create();
    await breakdown(card.id!, 'step2_fail');
    const partial = await poll(card.id!);
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.analyze_status).toBe('partial');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });

    const updated = await j14ThenResume(card.id!, 'held.txt', text('HELD'));
    expectCopy(updated, 'updated_free');
    expect(updated.phase).toBe('awaiting_retry');
    expect(updated.j14_free_regen_used).toBe(false);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });

    const done = await regen(card.id!, bump, true);
    expect(done.j14_free_regen_used).toBe(true);
    expect(done.match).toMatchObject({ basis: 'resume', score: 86 });
    expect(resumeRef(done)).toBe(updated.resume_file_id);
    expect(mockPrep.snapshot(card.id!)).toBe(text('HELD'));
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
    expect(mockPrep.history(card.id!).some((row) => row.releaseReason === 'user_regenerate')).toBe(
      true,
    );
    expect(mockPrep.reservation(card.id!)).toBeNull();
    expect(j14Events(card.id!)).toHaveLength(1);
    expect(JSON.stringify(mockPrep.events())).not.toContain('MARK-');
  });
});
