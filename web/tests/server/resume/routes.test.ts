import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/files/route';
import { DELETE } from '@/app/api/v1/files/[id]/route';
import { setResumeDeps, runResumeDailyCleanup } from '@/server/resume';
import { makeLogger } from '@/server/resume/safe-log';
import { textParser } from '@/server/resume/pdf-parser';
import type { PipelineDeps } from '@/server/resume/upload-pipeline';
import { makeFakes } from './fakes';

// 路由已改为 @/server/kb/context。本工作树没有 BE-11 的 l3-helpers / kb repo，
// 这里按同一约定注入：Bearer t-<userId> 即该用户，否则 401。
vi.mock('@/server/kb/context', async () => {
  const { HttpError } = await import('@/server/http/respond');
  return {
    getDeps: () => ({}),
    registerDepsFactory() {},
    async requireUser(req: Request) {
      const m = /^Bearer\s+t-(.+)$/i.exec(req.headers.get('authorization') ?? '');
      if (!m?.[1]) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
      return { userId: m[1], repo: {}, clock: { now: () => new Date() } };
    },
  };
});

const U1 = '11111111-1111-4111-8111-111111111111';

const sample = fs.readFileSync(
  path.resolve(__dirname, '../../fixtures/resume/resume-redact-sample.md'),
  'utf8',
);
function wire(
  enabled = true,
  redactSkipOrExtra?: ('phone' | 'email' | 'idcard')[] | Partial<PipelineDeps>,
) {
  const extra: Partial<PipelineDeps> = Array.isArray(redactSkipOrExtra)
    ? { redactSkip: redactSkipOrExtra }
    : (redactSkipOrExtra ?? {});
  const f = makeFakes({ enabled });
  setResumeDeps({
    repo: f.repo,
    storage: f.storage,
    parser: textParser,
    log: makeLogger(f.sink),
    newKey: (u) => `${u}/x`,
    ...extra,
  });
  return f;
}
function upload(purpose: string, name = 'cv.md', content = sample, user: string | null = U1) {
  const fd = new FormData();
  fd.set('file', new File([content], name));
  fd.set('purpose', purpose);
  const headers: Record<string, string> = user ? { authorization: `Bearer t-${user}` } : {};
  return POST(
    new Request('http://localhost/api/v1/files', { method: 'POST', body: fd, headers }),
    undefined as never,
  );
}
afterEach(() => setResumeDeps(null));

async function expectFlat(res: Response, status: number, code: string) {
  const body = (await res.json()) as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
    error?: unknown;
    request_id?: unknown;
  };
  expect(res.status).toBe(status);
  expect(body.code).toBe(code);
  expect(typeof body.message).toBe('string');
  expect((body.message as string).length).toBeGreaterThan(0);
  expect(body.error).toBeUndefined();
  expect(typeof body.request_id).toBe('string');
  expect(res.headers.get('x-request-id')).toBe(body.request_id);
  return body;
}

function del(fid: string, user: string | null = U1) {
  const headers: Record<string, string> = user ? { authorization: `Bearer t-${user}` } : {};
  return DELETE(new Request('http://localhost/x', { method: 'DELETE', headers }), {
    params: Promise.resolve({ id: fid }),
  });
}

describe('BE-6 /api/v1/files 路由', () => {
  it('未登录 401', async () => {
    wire();
    expect((await upload('resume', 'cv.md', sample, null)).status).toBe(401);
  });
  it('AC-09-38 201 只返回 UploadFile 白名单字段，不含原文/脱敏文本/存储路径', async () => {
    wire();
    const res = await upload('resume');
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ redact_status: 'ok', purpose: 'resume' });
    for (const k of ['extracted_text', 'resume_text_redacted', 'storage_key', 'user_id'])
      expect(body).not.toHaveProperty(k);
  });
  it('AC-09-27 脱敏失败仍是 201，redact_status=failed，不是 422', async () => {
    wire(true, ['phone']);
    const res = await upload('resume');
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
    });
    expect(body).not.toHaveProperty('error');
    expect(body).not.toHaveProperty('resume_text_redacted');
  });
  it('AC-09-37 开关关闭 403 RESUME_UPLOAD_DISABLED，带 request_id', async () => {
    wire(false);
    const b = await expectFlat(await upload('resume'), 403, 'RESUME_UPLOAD_DISABLED');
    expect(b.message).toBe('resume upload disabled');
  });
  it('简历错误出口都是扁平 { code, message }，body.error 不存在', async () => {
    wire();
    await expectFlat(await upload('resume', 'cv.md', sample, null), 401, 'UNAUTHORIZED');
    const badPurpose = await expectFlat(await upload('bogus'), 400, 'VALIDATION_ERROR');
    expect(badPurpose.details).toEqual({ field: 'purpose', reason: 'enum' });
    const fd = new FormData();
    fd.set('purpose', 'resume');
    await expectFlat(
      await POST(
        new Request('http://localhost/api/v1/files', {
          method: 'POST',
          body: fd,
          headers: { authorization: `Bearer t-${U1}` },
        }),
        undefined as never,
      ),
      400,
      'VALIDATION_ERROR',
    );
    const badType = await expectFlat(
      await upload('resume', 'a.docx', 'PK'),
      415,
      'UNSUPPORTED_FILE_TYPE',
    );
    expect(badType.message).toBe('unsupported file type');
    const tooBig = await expectFlat(
      await upload('resume', 'big.md', 'x'.repeat(10 * 1024 * 1024 + 1)),
      413,
      'PAYLOAD_TOO_LARGE',
    );
    expect(tooBig.message).toBe('file too large');
    wire(false);
    await expectFlat(await upload('resume'), 403, 'RESUME_UPLOAD_DISABLED');
    wire(true, { parser: { parse: async () => ({ text: ' ', pageCount: 1 }) } });
    const scanned = await expectFlat(
      await upload('resume', 'scan.pdf', '%PDF-1.4 x'),
      422,
      'SCANNED_PDF',
    );
    expect(scanned.message).toBe('scanned pdf not supported');
    wire();
    const missing = await expectFlat(
      await del('00000000-0000-4000-8000-000000000099'),
      404,
      'NOT_FOUND',
    );
    expect(missing.message).toBe('not found');
    await expectFlat(await del('00000000-0000-4000-8000-000000000099', null), 401, 'UNAUTHORIZED');
  });
  it('.docx 415', async () => {
    wire();
    expect((await upload('resume', 'a.docx', 'PK')).status).toBe(415);
  });
  it('purpose 非法 400', async () => {
    wire();
    expect((await upload('bogus')).status).toBe(400);
  });
  it('损坏 PDF ⇒ 201 parse_fail_reason=corrupt（unpdf 真实解析）', async () => {
    wire();
    const res = await upload('resume', 'a.pdf', '%PDF-1.4 garbage');
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      parse_status: 'failed',
      parse_fail_reason: 'corrupt',
      redact_status: null,
    });
  });
  it('DELETE 204 / 404', async () => {
    const f = wire();
    await upload('resume');
    const id = [...f.rows.keys()][0];
    expect((await del(id)).status).toBe(204);
    await expectFlat(await del(id), 404, 'NOT_FOUND');
  });
  it('runResumeDailyCleanup 可调用', async () => {
    wire();
    expect(await runResumeDailyCleanup()).toEqual({ swept: 0 });
  });
});
