/**
 * AC-09-48：上传开关关闭后，已有岗位卡的 resume_snapshot 仍用于匹配（basis=resume）。
 * AC-09-41(a)：普通重传不扣次、不自动重跑；点重新生成才计 1 次，并按新快照出分。
 * 不重复 BE8-3 的 handleUpload / scoreMatch 用例。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as matchR from '@/app/api/v1/job-cards/[jobCardId]/match/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import type { GatewayRequest } from '@/server/llm/gateway';
import { prepCardDb, setPrepCardDb, type PrepFile } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const jd = '岗'.repeat(60);
const OLD = '熟悉 Python 数据分析与报表，做过经营看板。';
const NEW = '熟悉 Java 并发与 JVM 调优，负责过交易链路。';
const OLD_QUOTE = '熟悉 Python 数据分析';
const NEW_QUOTE = '熟悉 Java 并发与 JVM';
const calls: GatewayRequest[] = [];

beforeEach(() => {
  calls.length = 0;
  setPrepCardDb(null);
  setMatchCards(null);
  st.llm.chat = async (req) => {
    calls.push(req);
    const user = req.messages.find((m) => m.role === 'user')?.content ?? '';
    const quote = user.includes(NEW_QUOTE) ? NEW_QUOTE : OLD_QUOTE;
    const ref = /<resume id="([^"]+)"/.exec(user)?.[1] ?? '';
    return {
      content: JSON.stringify({
        skills: [
          {
            name: '经历',
            level: 'mastered',
            evidence: [{ type: 'resume', ref_id: ref, quote }],
          },
        ],
      }),
      model: 'grok-4.3',
      attempts: 1,
      usage: { tokens_in: 0, tokens_cached: 0, tokens_out: 0 },
      cost_usd: 0,
    };
  };
});

function usage() {
  const row = st.repo.usage.get(`${UID}:2026-10-28`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function resume(snapshot: string): string {
  const id = crypto.randomUUID();
  const file: PrepFile = {
    id,
    userId: UID,
    purpose: 'resume',
    parseStatus: 'done',
    redactStatus: 'ok',
    redactFailReason: null,
    extractedText: null,
    snapshot,
    deleted: false,
  };
  prepCardDb().files.set(id, file);
  return id;
}

async function cardWith(snapshot: string): Promise<string> {
  const created = await call(postR.POST, 'POST', {
    body: { jd_text: jd, title: '卡A', resume_file_id: resume(snapshot) },
  });
  expect(created.status).toBe(201);
  const id = created.body?.id as string;
  await prepCardDb().repo.applyBreakdown(UID, id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    breakdown_json: { skills: [{ name: '经历', kind: 'hard', weight: 100 }] },
  });
  const row = prepCardDb().repo.rows.get(id)!;
  row.match_score = 40;
  row.match_basis = 'resume';
  row.confidence = 'low';
  row.match_json = { score: 40, basis: 'resume', confidence: 'low', skills: [] };
  return id;
}

function prompt(): string {
  return calls.at(-1)?.messages.find((m) => m.role === 'user')?.content ?? '';
}

describe('简历快照在开关关闭和重传时的匹配', () => {
  it('AC-09-48 关闭上传后重新生成仍用已有快照，basis=resume，不报错', async () => {
    const id = await cardWith(OLD);
    st.repo.publicConfig.resume_upload_enabled = false;
    const res = await call(matchR.POST, 'POST', {
      path: `/api/v1/job-cards/${id}/match`,
      params: { jobCardId: id },
    });
    expect(res.status).toBe(202);
    expect(res.body?.code).toBeUndefined();
    expect(res.body).toMatchObject({
      match_basis: 'resume',
      match_score: 100,
      has_resume: true,
      match: { basis: 'resume', score: 100 },
    });
    expect(prompt()).toContain(OLD);
    expect(prepCardDb().repo.rows.get(id)?.resume_snapshot).toBe(OLD);
    expect(usage()).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-48 关闭上传后挂上未入库的简历返回 403，快照和匹配不变且不扣次', async () => {
    const id = await cardWith(OLD);
    st.repo.publicConfig.resume_upload_enabled = false;
    const denied = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { resume_file_id: crypto.randomUUID() },
    });
    expect(denied.status).toBe(403);
    expect(denied.body?.code).toBe('RESUME_UPLOAD_DISABLED');
    expect(resolveError(denied.body as ApiErrorBody, 'prep').key).toBe(
      'prep.resume_upload_disabled',
    );
    const row = prepCardDb().repo.rows.get(id)!;
    expect(row.resume_snapshot).toBe(OLD);
    expect(row.match_score).toBe(40);
    expect(row.stale).toBe(false);
    expect(calls).toHaveLength(0);
    expect(usage()).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-48 关闭上传后只改标题，已有快照逐字保留且不跑匹配', async () => {
    const id = await cardWith(OLD);
    st.repo.publicConfig.resume_upload_enabled = false;
    const patched = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { title: '新标题' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: '新标题', has_resume: true, stale: false });
    expect(prepCardDb().repo.rows.get(id)?.resume_snapshot).toBe(OLD);
    expect(calls).toHaveLength(0);
    expect(usage()).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-41(a) 普通重传不扣次、不调用模型、不改已有匹配，只标 stale', async () => {
    const id = await cardWith(OLD);
    const patched = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { resume_file_id: resume(NEW) },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      stale: true,
      has_resume: true,
      match_score: 40,
      match_basis: 'resume',
      j14_free_regen_used: false,
    });
    const row = prepCardDb().repo.rows.get(id)!;
    expect(row.resume_snapshot).toBe(NEW);
    expect(row.match_json).toMatchObject({ score: 40 });
    expect(row.analyze_status).toBe('ready');
    expect(calls).toHaveLength(0);
    expect(usage()).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-41(a) 重传后点重新生成计 1 次，并按新快照给出 basis=resume', async () => {
    const id = await cardWith(OLD);
    const patched = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { resume_file_id: resume(NEW) },
    });
    expect(patched.status).toBe(200);
    expect(usage()).toEqual({ used: 0, reserved: 0 });
    const res = await call(matchR.POST, 'POST', {
      path: `/api/v1/job-cards/${id}/match`,
      params: { jobCardId: id },
    });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      match_basis: 'resume',
      match_score: 100,
      stale: true,
      j14_free_regen_used: false,
    });
    expect(prompt()).toContain(NEW);
    expect(prompt()).not.toContain('Python');
    expect(prepCardDb().repo.rows.get(id)?.resume_snapshot).toBe(NEW);
    expect(usage()).toEqual({ used: 1, reserved: 0 });
  });
});
