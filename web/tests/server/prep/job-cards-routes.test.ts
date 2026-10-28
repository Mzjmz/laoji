import { beforeEach, describe, expect, it } from 'vitest';
import * as cardR from '@/app/api/v1/job-cards/[jobCardId]/route';
import * as postR from '@/app/api/v1/job-cards/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { guardResumeForModel } from '@/server/resume/pre-model-guard';
import { prepCardDb, setPrepCardDb, type PrepFile } from '@/server/prep/cards';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const jd = '岗'.repeat(60);
beforeEach(() => setPrepCardDb(null));

function key(body: Record<string, unknown> | null, ctx: 'prep' | 'default' = 'prep') {
  return resolveError(body as ApiErrorBody, ctx).key;
}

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

describe('POST/GET /job-cards 与 GET/PATCH /job-cards/{id}', () => {
  it('AC-09-1 JD 49 个码点拦截且对照表是 prep.jd_too_short，50 个码点可建卡', async () => {
    const short = await call(postR.POST, 'POST', { body: { jd_text: '😀'.repeat(49) } });
    expect(short.status).toBe(400);
    expect(short.body).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'jd_text' } });
    expect(key(short.body, 'default')).toBe('prep.jd_too_short');
    const ok = await call(postR.POST, 'POST', {
      body: { jd_text: '😀'.repeat(50), title: '码点' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ title: '码点', phase: 'done', analyze_status: 'none' });
    expect([...(ok.body?.jd_text as string)].length).toBe(50);
  });

  it('AC-09-1 缺 JD、JD 过长、标题和公司过长走 error-map', async () => {
    const missing = await call(postR.POST, 'POST', { body: {} });
    expect(missing.body).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'jd_text' } });
    const long = await call(postR.POST, 'POST', { body: { jd_text: '岗'.repeat(20_001) } });
    expect(long.status).toBe(400);
    expect(key(long.body)).toBe('prep.jd_too_long');
    const title = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '题'.repeat(51) } });
    expect(key(title.body)).toBe('prep.title_too_long');
    const company = await call(postR.POST, 'POST', {
      body: { jd_text: jd, company: '司'.repeat(51) },
    });
    expect(key(company.body)).toBe('prep.company_too_long');
  });

  it('AC-09-36 默认 50 张拦截，改 job_cards_max 不发版即生效，别人的卡不占名额', async () => {
    for (let i = 0; i < 50; i++)
      await call(postR.POST, 'POST', { body: { jd_text: jd, title: `卡${i}` } });
    const full = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '第五十一' } });
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { key: 'job_cards', limit: 50 },
    });
    expect(key(full.body)).toBe('prep.job_cards_full');
    setPrepCardDb(null);
    st.repo.publicConfig.job_cards_max = 1;
    expect((await call(postR.POST, 'POST', { body: { jd_text: jd, title: '甲' } })).status).toBe(
      201,
    );
    const blocked = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '乙' } });
    expect(blocked.body).toMatchObject({ details: { key: 'job_cards', limit: 1 } });
    st.repo.publicConfig.job_cards_max = 2;
    expect((await call(postR.POST, 'POST', { body: { jd_text: jd, title: '乙' } })).status).toBe(
      201,
    );
    const row = [...prepCardDb().repo.rows.values()].find((r) => r.title === '甲')!;
    row.user_id = '22222222-2222-4222-8222-222222222222';
    expect((await call(postR.POST, 'POST', { body: { jd_text: jd, title: '丙' } })).status).toBe(
      201,
    );
  });

  it('AC-09-21 不要求也不回传跨境同意字段，带上旧字段仍可建卡和编辑', async () => {
    const created = await call(postR.POST, 'POST', {
      body: {
        jd_text: jd,
        title: '无同意',
        cross_border_consent: false,
        cross_border_consent_version: 'v1',
        cross_border_consent_at: '2020-01-01T00:00:00Z',
      },
    });
    expect(created.status).toBe(201);
    const raw = JSON.stringify(created.body);
    expect(raw).not.toContain('cross_border_consent');
    expect(raw).not.toContain('CONSENT_REQUIRED');
    const id = created.body?.id as string;
    const patched = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { self_intro: '只写经历', cross_border_consent: true },
    });
    expect(patched.status).toBe(200);
    expect(JSON.stringify(patched.body)).not.toContain('cross_border_consent');
    expect(patched.body?.self_intro).toBe('只写经历');
  });

  it('AC-09-37 开关关闭时新挂简历 403 RESUME_UPLOAD_DISABLED，无简历仍 201，已有快照仍可 GET', async () => {
    const fileId = resume();
    const created = await call(postR.POST, 'POST', {
      body: { jd_text: jd, title: '已有简历', resume_file_id: fileId },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ has_resume: true, redact_status: 'ok' });
    st.repo.publicConfig.resume_upload_enabled = false;
    const again = await call(postR.POST, 'POST', { body: { jd_text: jd, resume_file_id: fileId } });
    expect(again.status).toBe(403);
    expect(again.body).toMatchObject({ code: 'RESUME_UPLOAD_DISABLED' });
    expect(typeof again.body?.request_id).toBe('string');
    expect(again.headers.get('x-request-id')).toBe(again.body?.request_id);
    expect(key(again.body)).toBe('prep.resume_upload_disabled');
    const plain = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '仅 JD' } });
    expect(plain.status).toBe(201);
    expect(plain.body?.has_resume).toBe(false);
    const got = await call(cardR.GET, 'GET', { params: { jobCardId: created.body?.id as string } });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ has_resume: true, resume_file_id: fileId });
    expect(JSON.stringify(got.body)).not.toContain('熟悉 Java');
  });

  it('AC-09-1 建卡后 GET 形状与列表游标、jobcard_create 埋点', async () => {
    const fileId = crypto.randomUUID();
    const extracted = '数'.repeat(80);
    prepCardDb().files.set(fileId, {
      id: fileId,
      userId: UID,
      purpose: 'jd',
      parseStatus: 'done',
      redactStatus: null,
      redactFailReason: null,
      extractedText: extracted,
      snapshot: null,
      deleted: false,
    });
    const created = await call(postR.POST, 'POST', {
      body: { jd_file_id: fileId, jd_text: '短', title: '文件', self_intro: '做过数仓' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      jd_text: extracted,
      jd_file_id: fileId,
      step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
      questions_status: 'none',
      progress: 0,
      stale: false,
      redact_status: null,
      redact_fail_reason: null,
      j14_free_regen_used: false,
      generic_questions: false,
    });
    const id = created.body?.id as string;
    const got = await call(cardR.GET, 'GET', { params: { jobCardId: id } });
    expect(got.status).toBe(200);
    expect(got.body?.step_status).toEqual(created.body?.step_status);
    await call(postR.POST, 'POST', { body: { jd_text: jd, title: '第二张' } });
    const listed = await call(postR.GET, 'GET', { path: '/job-cards?limit=1' });
    expect(listed.status).toBe(200);
    expect(listed.body?.items).toHaveLength(1);
    expect((listed.body?.items as { title: string }[])[0]?.title).toBe('第二张');
    expect(JSON.stringify(listed.body?.items)).not.toContain('jd_text');
    expect(typeof listed.body?.next_cursor).toBe('string');
    const page2 = await call(postR.GET, 'GET', {
      path: `/job-cards?limit=1&cursor=${listed.body?.next_cursor as string}`,
    });
    expect(page2.body?.next_cursor).toBeNull();
    expect((page2.body?.items as { id: string }[])[0]?.id).toBe(id);
    expect(st.repo.events[0]).toMatchObject({
      name: 'jobcard_create',
      props: { job_card_id: id, source: 'file', has_resume: false, has_self_intro: true },
    });
    expect(JSON.stringify(st.repo.events)).not.toContain(extracted);
  });

  it('AC-09-1 PATCH 改 JD 或自述标 stale，过短 JD 不落库', async () => {
    const created = await call(postR.POST, 'POST', { body: { jd_text: jd, title: '原标题' } });
    const id = created.body?.id as string;
    const bad = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { jd_text: '太短' },
    });
    expect(bad.status).toBe(400);
    expect(key(bad.body)).toBe('prep.jd_too_short');
    const kept = await call(cardR.GET, 'GET', { params: { jobCardId: id } });
    expect(kept.body?.jd_text).toBe(jd);
    expect(kept.body?.stale).toBe(false);
    const renamed = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { title: '新标题' },
    });
    expect(renamed.body).toMatchObject({ title: '新标题', stale: false });
    const edited = await call(cardR.PATCH, 'PATCH', {
      params: { jobCardId: id },
      body: { self_intro: '补充经历' },
    });
    expect(edited.body).toMatchObject({ self_intro: '补充经历', stale: true });
  });

  it('AC-09-37 脱敏进行中 409、扫描件 422、漏脱敏仍 201 且正文不出现手机号', async () => {
    const pending = await call(postR.POST, 'POST', {
      body: {
        jd_text: jd,
        resume_file_id: resume({ redactStatus: 'pending', parseStatus: 'pending' }),
      },
    });
    expect(pending).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'redacting' } },
    });
    const scanned = await call(postR.POST, 'POST', {
      body: { jd_text: jd, resume_file_id: resume({ parseStatus: 'scanned_pdf' }) },
    });
    expect(scanned).toMatchObject({ status: 422, body: { code: 'SCANNED_PDF' } });
    const phone = '13812345678';
    const leaked = await call(postR.POST, 'POST', {
      body: {
        jd_text: jd,
        resume_file_id: resume({ snapshot: `熟悉 Java。电话 ${phone}`, redactStatus: 'ok' }),
      },
    });
    expect(leaked.status).toBe(201);
    expect(leaked.body).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      has_resume: false,
      resume_file_id: null,
    });
    expect(JSON.stringify(leaked.body)).not.toContain(phone);
    expect(prepCardDb().repo.rows.get(leaked.body?.id as string)?.resume_snapshot).toBeNull();
    expect(JSON.stringify(leaked.body)).not.toContain('RESUME_REDACT_FAILED');
  });

  it('AC-09-1 未登录 401，别人的卡和不存在的 id 是 404，坏 id 是 400', async () => {
    expect((await call(postR.POST, 'POST', { token: null, body: { jd_text: jd } })).status).toBe(
      401,
    );
    expect((await call(postR.GET, 'GET', { token: null })).status).toBe(401);
    const created = await call(postR.POST, 'POST', { body: { jd_text: jd } });
    const id = created.body?.id as string;
    prepCardDb().repo.rows.get(id)!.user_id = '22222222-2222-4222-8222-222222222222';
    expect((await call(cardR.GET, 'GET', { params: { jobCardId: id } })).status).toBe(404);
    expect((await call(cardR.PATCH, 'PATCH', { params: { jobCardId: id }, body: {} })).status).toBe(
      404,
    );
    expect(
      (await call(cardR.GET, 'GET', { params: { jobCardId: crypto.randomUUID() } })).status,
    ).toBe(404);
    expect((await call(cardR.GET, 'GET', { params: { jobCardId: 'bad' } })).status).toBe(400);
    const badCursor = await call(postR.GET, 'GET', { path: '/job-cards?cursor=%%%' });
    expect(badCursor.status).toBe(400);
  });

  it.fails('AC-09-48 开关关闭后已上传的共享简历仍可建卡', async () => {
    // DEFECT: PRD v2.7 简历开关关闭只阻止新上传；已上传的共享简历仍可选用建卡。
    // openapi POST /job-cards 未列 403。本路由按任务与 0002 resume_file_id 注释返回 403。
    st.repo.publicConfig.resume_upload_enabled = false;
    const res = await call(postR.POST, 'POST', { body: { jd_text: jd, resume_file_id: resume() } });
    expect(res.status).toBe(201);
  });

  it.fails('AC-09-1 DEFECT: guardResumeForModel 对过短 JD 返回 422，岗位卡契约是 400', () => {
    // DEFECT: pre-model-guard 把 J6 收成 422 VALIDATION_ERROR。POST /job-cards 是 400。路由不走这个状态码。
    const r = guardResumeForModel({ jdText: '短' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });
});
