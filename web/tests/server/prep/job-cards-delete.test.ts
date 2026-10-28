import { beforeEach, describe, expect, it } from 'vitest';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { attachJobprepHold, prepCardDb, setPrepCardDb, type PrepFile } from '@/server/prep/cards';
import type { JobCardRow } from '@/server/prep/repo/types';
import { memCtx, UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const jd = '岗'.repeat(60);
const DAY = '2026-10-28';
const OTHER = '22222222-2222-4222-8222-222222222222';
beforeEach(() => setPrepCardDb(null));

function resume(over: Partial<PrepFile> = {}): string {
  const id = crypto.randomUUID();
  prepCardDb().files.set(id, {
    id,
    userId: UID,
    purpose: 'resume',
    parseStatus: 'done',
    redactStatus: 'ok',
    redactFailReason: null,
    extractedText: null,
    snapshot: '熟悉 Java 并发与 JVM 调优，负责过交易链路。',
    deleted: false,
    ...over,
  });
  return id;
}

async function make(title: string, resumeId?: string): Promise<string> {
  const res = await call(postR.POST, 'POST', {
    body: { jd_text: jd, title, ...(resumeId ? { resume_file_id: resumeId } : {}) },
  });
  expect(res.status).toBe(201);
  return res.body?.id as string;
}

function row(id: string): JobCardRow {
  const found = prepCardDb().repo.rows.get(id);
  if (!found) throw new Error('missing card');
  return found;
}

function fillAnalysis(id: string): void {
  const card = row(id);
  card.self_intro = '自述';
  card.breakdown_json = { summary: '拆解' };
  card.match_json = { score: 81 };
  card.plan_json = { checklist: [{ id: 'c1' }] };
  card.questions_json = [{ id: 'q1' }];
  card.match_score = 81;
  card.match_basis = 'resume';
  card.confidence = 'normal';
  card.last_error = 'prep.failed';
}

async function jobprep() {
  const rows = await st.repo.getQuotaUsage(UID, DAY);
  const hit = rows.find((item) => item.key === 'jobprep_daily');
  return { used: hit?.used ?? 0, reserved: hit?.reserved ?? 0 };
}

async function del(id: string, token?: string | null) {
  return call(cardR.DELETE, 'DELETE', {
    params: { jobCardId: id },
    ...(token === undefined ? {} : { token }),
  });
}

describe('DELETE /job-cards/{id}', () => {
  it('AC-09-39 删除后解析、快照和自述清空，GET 404，名额可再新建', async () => {
    st.repo.publicConfig.job_cards_max = 1;
    const id = await make('仅有');
    fillAnalysis(id);
    const blocked = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '第二张' } });
    expect(blocked.status).toBe(409);

    const removed = await del(id);
    expect(removed.status).toBe(204);
    expect(removed.body).toBeNull();
    const card = row(id);
    expect(card.deleted_at).toBeTruthy();
    expect(card.resume_snapshot).toBeNull();
    expect(card.self_intro).toBeNull();
    expect(card.breakdown_json).toBeNull();
    expect(card.match_json).toBeNull();
    expect(card.plan_json).toBeNull();
    expect(card.questions_json).toBeNull();
    expect(card.match_score).toBeNull();
    expect(card.match_basis).toBeNull();
    expect(card.confidence).toBeNull();
    expect(card.last_error).toBeNull();
    expect((await call(cardR.GET, 'GET', { params: { jobCardId: id } })).status).toBe(404);

    const again = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '再建' } });
    expect(again.status).toBe(201);
    const list = await call(postR.GET, 'GET');
    expect(list.status).toBe(200);
    const items = list.body?.items as { id: string; title: string }[];
    expect(items.map((item) => item.title)).toEqual(['再建']);
    expect(items.some((item) => item.id === id)).toBe(false);
  });

  it('AC-09-39 未结算的 jobprep 预留经 quota-hold 释放', async () => {
    const id = await make('预留中');
    const hold = await holdQuota(memCtx(st.repo), 'jobprep_daily');
    attachJobprepHold(prepCardDb(), id, hold);
    expect(await jobprep()).toEqual({ used: 0, reserved: 1 });
    expect((await del(id)).status).toBe(204);
    expect(await jobprep()).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-39 已结算次数不因删卡退回', async () => {
    const id = await make('已结算');
    const hold = await holdQuota(memCtx(st.repo), 'jobprep_daily');
    await hold.settle();
    attachJobprepHold(prepCardDb(), id, hold);
    expect(await jobprep()).toEqual({ used: 1, reserved: 0 });
    expect((await del(id)).status).toBe(204);
    expect(await jobprep()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-47 删 A 后共享简历还在，卡 B 的快照和解析不变', async () => {
    const fileId = resume();
    const snap = prepCardDb().files.get(fileId)?.snapshot;
    const a = await make('卡A', fileId);
    const b = await make('卡B', fileId);
    fillAnalysis(b);
    row(b).breakdown_json = { summary: 'B拆解' };
    row(b).match_score = 70;

    expect((await del(a)).status).toBe(204);
    expect(row(a).resume_snapshot).toBeNull();
    expect(row(a).breakdown_json).toBeNull();
    expect(prepCardDb().files.get(fileId)).toMatchObject({ deleted: false, snapshot: snap });
    expect(row(b).deleted_at).toBeNull();
    expect(row(b).resume_file_id).toBe(fileId);
    expect(row(b).resume_snapshot).toBe(snap);
    expect(row(b).breakdown_json).toEqual({ summary: 'B拆解' });
    expect(row(b).match_score).toBe(70);
    expect(row(b).self_intro).toBe('自述');

    const got = await call(cardR.GET, 'GET', { params: { jobCardId: b } });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      title: '卡B',
      has_resume: true,
      resume_file_id: fileId,
      breakdown: { summary: 'B拆解' },
      match_score: 70,
    });
    expect(JSON.stringify(got.body)).not.toContain('熟悉 Java');
  });

  it('AC-09-39 删 A 不释放卡 B 的未结算预留', async () => {
    const a = await make('甲');
    const b = await make('乙');
    const ctx = memCtx(st.repo);
    attachJobprepHold(prepCardDb(), a, await holdQuota(ctx, 'jobprep_daily'));
    const holdB = await holdQuota(ctx, 'jobprep_daily');
    attachJobprepHold(prepCardDb(), b, holdB);
    expect(await jobprep()).toEqual({ used: 0, reserved: 2 });
    expect((await del(a)).status).toBe(204);
    expect(await jobprep()).toEqual({ used: 0, reserved: 1 });
    expect((await call(cardR.GET, 'GET', { params: { jobCardId: b } })).status).toBe(200);
    await holdB.settle();
    expect(await jobprep()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-39 不存在、他人的卡和再次删除是 404，坏 id 400，未登录 401', async () => {
    const id = await make('本人');
    const hold = await holdQuota(memCtx(st.repo), 'jobprep_daily');
    attachJobprepHold(prepCardDb(), id, hold);
    row(id).user_id = OTHER;
    expect((await del(id)).status).toBe(404);
    expect(await jobprep()).toEqual({ used: 0, reserved: 1 });
    expect(row(id).deleted_at).toBeNull();
    row(id).user_id = UID;

    expect((await del(id)).status).toBe(204);
    expect((await del(id)).status).toBe(404);
    expect((await del(crypto.randomUUID())).status).toBe(404);
    expect((await del('bad')).status).toBe(400);
    expect((await del(id, null)).status).toBe(401);
    expect(await jobprep()).toEqual({ used: 0, reserved: 0 });
  });

  // DEFECT: PRD AC-09-39 要求删卡时 JD 一并删除。0002 jd_text 非空且长度为 50–20000，
  // 软删行不能写成空。DELETE 按 schema 保留 jd_text，GET 与列表不再返回这张卡。
  it.fails('DEFECT: AC-09-39 DELETE 后行内 jd_text 应被清空', async () => {
    const id = await make('留下 JD');
    expect((await del(id)).status).toBe(204);
    expect(row(id).jd_text).toBeNull();
  });
});
