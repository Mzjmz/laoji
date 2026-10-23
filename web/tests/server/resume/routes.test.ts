import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/files/route';
import { DELETE } from '@/app/api/v1/files/[id]/route';
import { setResumeDeps, runResumeDailyCleanup } from '@/server/resume';
import { makeLogger } from '@/server/resume/safe-log';
import { textParser } from '@/server/resume/pdf-parser';
import { setup as setupL1, U1 } from '../l3-helpers';
import { makeFakes } from './fakes';

const sample = fs.readFileSync(path.resolve(__dirname, '../../../../../test-fixtures/resume-redact-sample.md'), 'utf8');
function wire(enabled = true) {
  setupL1();
  const f = makeFakes({ enabled });
  setResumeDeps({ repo: f.repo, storage: f.storage, parser: textParser, log: makeLogger(f.sink), newKey: (u) => `${u}/x` });
  return f;
}
function upload(purpose: string, name = 'cv.md', content = sample, user: string | null = U1) {
  const fd = new FormData();
  fd.set('file', new File([content], name));
  fd.set('purpose', purpose);
  const headers: Record<string, string> = user ? { authorization: `Bearer t-${user}` } : {};
  return POST(new Request('http://localhost/api/v1/files', { method: 'POST', body: fd, headers }), undefined as never);
}
afterEach(() => setResumeDeps(null));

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
    for (const k of ['extracted_text', 'resume_text_redacted', 'storage_key', 'user_id']) expect(body).not.toHaveProperty(k);
  });
  it('AC-09-37 开关关闭 403 RESUME_UPLOAD_DISABLED，带 request_id', async () => {
    wire(false);
    const res = await upload('resume');
    const b = (await res.json()) as { error: { code: string; request_id: string } };
    expect(res.status).toBe(403);
    expect(b.error.code).toBe('RESUME_UPLOAD_DISABLED');
    expect(b.error.request_id).toBeTruthy();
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
    expect(await res.json()).toMatchObject({ parse_status: 'failed', parse_fail_reason: 'corrupt', redact_status: null });
  });
  it('DELETE 204 / 404', async () => {
    const f = wire();
    await upload('resume');
    const id = [...f.rows.keys()][0];
    const del = (fid: string) =>
      DELETE(new Request('http://localhost/x', { method: 'DELETE', headers: { authorization: `Bearer t-${U1}` } }), { params: Promise.resolve({ id: fid }) });
    expect((await del(id)).status).toBe(204);
    expect((await del(id)).status).toBe(404);
  });
  it('runResumeDailyCleanup 可调用', async () => {
    wire();
    expect(await runResumeDailyCleanup()).toEqual({ swept: 0 });
  });
});
