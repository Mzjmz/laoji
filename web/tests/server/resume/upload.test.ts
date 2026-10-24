import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { makeLogger } from '@/server/resume/safe-log';
import { validateFile, MAX_FILE_BYTES } from '@/server/resume/validate';
import { isScannedPdf } from '@/server/resume/scanned-pdf';
import { ParseError } from '@/server/resume/ports';
import { makeFakes } from './fakes';

const sample = fs.readFileSync(
  path.resolve(__dirname, '../../fixtures/resume/resume-redact-sample.md'),
  'utf8',
);
const enc = (s: string) => new TextEncoder().encode(s);
let k = 0;
function setup(o: { enabled?: boolean } & Partial<PipelineDeps> = {}) {
  const f = makeFakes(o);
  const deps: PipelineDeps = {
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (u) => `${u}/k${++k}`,
    ...o,
  };
  return { f, deps };
}
const up = (purpose: 'resume' | 'entry' = 'resume', filename = 'cv.md', body = enc(sample)) => ({
  userId: 'u1',
  requestId: 'r1',
  purpose,
  filename,
  body,
});
const PII = ['13800138000', '138-0013-8000', 'zhangwei', '310115199506121234', '张伟'];
const assertNoPii = (logs: string[]) =>
  logs.forEach((l) => PII.forEach((p) => expect(l).not.toContain(p)));

describe('BE-6 校验', () => {
  it('AC-09 >10MB 413 PAYLOAD_TOO_LARGE', () =>
    expect(validateFile('a.md', MAX_FILE_BYTES + 1, enc('x'))).toMatchObject({ status: 413 }));
  it('AC-09 .docx 415 UNSUPPORTED_FILE_TYPE', () =>
    expect(validateFile('a.docx', 10, enc('PK'))).toMatchObject({ status: 415 }));
  it('伪装 pdf 415', () =>
    expect(validateFile('a.pdf', 10, enc('hello'))).toMatchObject({ status: 415 }));
  it('合法 md/txt/pdf', () => {
    expect(validateFile('a.MD', 3, enc('abc'))).toMatchObject({ ok: true, mime: 'text/markdown' });
    expect(validateFile('a.pdf', 9, enc('%PDF-1.7'))).toMatchObject({ ok: true });
  });
  it('扫描件判定', () => {
    expect(isScannedPdf('  \n ', 3)).toBe(true);
    expect(isScannedPdf('x'.repeat(200), 3)).toBe(false);
  });
});

describe('BE-6 上传与脱敏流程', () => {
  it('AC-09-37 开关关闭 403 RESUME_UPLOAD_DISABLED', async () => {
    const { deps } = setup({ enabled: false });
    expect(await handleUpload(deps, up())).toMatchObject({
      status: 403,
      body: { error: { code: 'RESUME_UPLOAD_DISABLED' } },
    });
  });
  it('AC-09-38 成功：清空原文、删原文件、写脱敏文本、埋点一次、日志无原文', async () => {
    const { f, deps } = setup();
    const res = await handleUpload(deps, up());
    expect(res.status).toBe(201);
    const row = [...f.rows.values()][0];
    expect(row).toMatchObject({ redact_status: 'ok', extracted_text: null, parse_status: 'done' });
    expect(row.resume_text_redacted).toContain('[手机]');
    expect(row.file_deleted_at).not.toBeNull();
    expect(f.objects.size).toBe(0);
    expect(f.events).toEqual([
      {
        user_id: 'u1',
        props: {
          upload_file_id: row.id,
          result: 'ok',
          fail_reason: null,
          redacted_count: row.redacted_count,
        },
      },
    ]);
    assertNoPii(f.logs);
  });
  it('AC-09-27 MOCK_REDACT_SKIP=phone ⇒ 201 redact_status=failed/strong_rule_hit、删原文件，不返回 422', async () => {
    const { f, deps } = setup({ redactSkip: ['phone'] });
    const res = await handleUpload(deps, up());
    expect(res).toMatchObject({
      status: 201,
      body: {
        redact_status: 'failed',
        redact_fail_reason: 'strong_rule_hit',
        extracted_text: null,
        resume_text_redacted: null,
      },
    });
    expect(res).not.toMatchObject({ status: 422 });
    const row = [...f.rows.values()][0];
    expect(row).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      extracted_text: null,
      resume_text_redacted: null,
    });
    expect(f.objects.size).toBe(0);
    expect(f.events[0].props).toMatchObject({
      result: 'failed',
      fail_reason: 'strong_rule_hit',
      redacted_count: null,
    });
    assertNoPii(f.logs);
    expect(f.logs.some((l) => l.includes('resume_redact_failed'))).toBe(true);
    expect(f.logs.some((l) => l.includes('RESUME_REDACT_FAILED'))).toBe(true);
  });
  it('脱敏 30s 超时 ⇒ 201 failed/timeout，不返回 422', async () => {
    const { f, deps } = setup({
      redactTimeoutMs: 10,
      redactImpl: () => new Promise(() => undefined) as never,
    });
    expect(await handleUpload(deps, up())).toMatchObject({
      status: 201,
      body: { redact_status: 'failed', redact_fail_reason: 'timeout' },
    });
    expect([...f.rows.values()][0]).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
    });
  });
  it('解析 60s 超时 ⇒ 201 parse_status=failed/timeout，redact_status=null，不删文件', async () => {
    const { f, deps } = setup({
      parseTimeoutMs: 10,
      parser: { parse: () => new Promise(() => undefined) },
    });
    const res = await handleUpload(deps, up());
    expect(res).toMatchObject({
      status: 201,
      body: { parse_status: 'failed', parse_fail_reason: 'timeout', redact_status: null },
    });
    expect(f.objects.size).toBe(1);
    expect(f.events[0].props).toMatchObject({ result: 'parse_failed', fail_reason: 'timeout' });
  });
  it('解析损坏 ⇒ 201 corrupt', async () => {
    const { deps } = setup({
      parser: {
        parse: async () => {
          throw new ParseError('corrupt');
        },
      },
    });
    expect(await handleUpload(deps, up())).toMatchObject({
      status: 201,
      body: { parse_fail_reason: 'corrupt' },
    });
  });
  it('扫描件 ⇒ 422 SCANNED_PDF，埋点 parse_failed/scanned', async () => {
    const { f, deps } = setup({ parser: { parse: async () => ({ text: '', pageCount: 2 }) } });
    expect(await handleUpload(deps, up('resume', 'a.pdf', enc('%PDF-1.4 ...')))).toMatchObject({
      status: 422,
      body: { error: { code: 'SCANNED_PDF' } },
    });
    expect(f.events[0].props).toMatchObject({ result: 'parse_failed', fail_reason: 'scanned' });
  });
  it('非简历不脱敏、不埋点', async () => {
    const { f, deps } = setup();
    expect(await handleUpload(deps, up('entry'))).toMatchObject({
      status: 201,
      body: { parse_status: 'done', redact_status: null },
    });
    expect(f.events).toHaveLength(0);
  });
});
