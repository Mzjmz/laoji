import { afterEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/files/route';
import { toApiError } from '@/lib/api/client';
import { resolveError } from '@/lib/errors';
import { uploadErrorKey } from '@/lib/knowledge/organize-errors';
import { setResumeDeps } from '@/server/resume';
import { makeLogger } from '@/server/resume/safe-log';
import { MAX_FILE_BYTES } from '@/server/resume/validate';
import { makeFakes } from '../resume/fakes';
import { installMemDeps, TOKEN } from './route-helpers';

// POST /files。解析用 resume/fakes 的替身：整段正文当 1 页，空白不算字。
// 头 "%PDF-1.4" 是 8 个可见字，所以每页字数 = 8 + 正文里的字母数。
installMemDeps();
afterEach(() => setResumeDeps(null));

const HEADER = '%PDF-1.4';
let keySeq = 0;

function wire() {
  const f = makeFakes();
  setResumeDeps({
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (u) => `${u}/ac05-${++keySeq}`,
  });
  return f;
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 可见字数含 PDF 头。fakes 解析器 pageCount 固定为 1。 */
function pdfStub(visibleChars: number): Uint8Array {
  const extra = visibleChars - HEADER.length;
  if (extra < 0) throw new Error('pdf stub shorter than header');
  return bytesOf(`${HEADER}\n${'a'.repeat(extra)}`);
}

function sizedPdf(size: number): Uint8Array {
  const body = new Uint8Array(size);
  const head = bytesOf(`${HEADER}\n`);
  body.set(head.subarray(0, Math.min(head.length, body.length)));
  if (body.length > head.length) body.fill(0x61, head.length);
  return body;
}

function upload(filename: string, body: Uint8Array, purpose = 'entry') {
  const copy = new ArrayBuffer(body.byteLength);
  new Uint8Array(copy).set(body);
  const fd = new FormData();
  fd.set('file', new File([copy], filename));
  fd.set('purpose', purpose);
  return POST(
    new Request('http://localhost/api/v1/files', {
      method: 'POST',
      body: fd,
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
    undefined as never,
  );
}

async function flatError(res: Response) {
  const raw = (await res.clone().json()) as {
    code?: unknown;
    message?: unknown;
    error?: unknown;
    request_id?: unknown;
    id?: unknown;
  };
  expect(raw.error).toBeUndefined();
  expect(raw).not.toHaveProperty('id');
  expect(typeof raw.message).toBe('string');
  expect(typeof raw.request_id).toBe('string');
  expect(res.headers.get('x-request-id')).toBe(raw.request_id);
  const err = await toApiError(res);
  return { raw, err };
}

describe('POST /files AC-05 扫描件与类型', () => {
  it('AC-05-3 每页少于 20 字的 PDF：422 SCANNED_PDF → upload.scanned_pdf，抽出的文字不落库', async () => {
    const f = wire();
    const res = await upload('scan.pdf', pdfStub(19));
    expect(res.status).toBe(422);
    const { raw, err } = await flatError(res);
    expect(raw.code).toBe('SCANNED_PDF');
    expect(raw.message).toBe('scanned pdf not supported');
    expect(resolveError(err)).toMatchObject({
      key: 'upload.scanned_pdf',
      text: '暂不支持扫描版 PDF',
    });
    expect(uploadErrorKey(err)).toEqual({ key: 'upload.scanned_pdf' });
    // 扫描件原文件按解析失败保留，满 24h 再清。抽出的文字不写入行。
    expect([...f.rows.values()][0]).toMatchObject({
      parse_status: 'scanned_pdf',
      parse_fail_reason: 'scanned',
      extracted_text: null,
      purpose: 'entry',
    });
    expect(f.events).toHaveLength(0);
  });

  it('AC-05-3 每页正好 20 字的 PDF 不是扫描件', async () => {
    const f = wire();
    const res = await upload('page.pdf', pdfStub(20));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      purpose: 'entry',
      mime: 'application/pdf',
      parse_status: 'done',
    });
    expect([...f.rows.values()][0]?.parse_status).toBe('done');
  });

  it('AC-05-5 上传 .docx：415 UNSUPPORTED_FILE_TYPE → upload.bad_type，不落库', async () => {
    const f = wire();
    const res = await upload('notes.docx', bytesOf('PK'));
    expect(res.status).toBe(415);
    const { raw, err } = await flatError(res);
    expect(raw.code).toBe('UNSUPPORTED_FILE_TYPE');
    expect(raw.message).toBe('unsupported file type');
    expect(resolveError(err, 'default', { ext: 'docx' })).toMatchObject({
      key: 'upload.bad_type',
      text: '不支持 .docx 格式',
    });
    expect(uploadErrorKey(err, 'docx')).toEqual({
      key: 'upload.bad_type',
      vars: { ext: 'docx' },
    });
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
  });

  it('AC-05-2 正好 10MB 的 PDF 通过大小校验', async () => {
    expect(MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
    const f = wire();
    const res = await upload('fit.pdf', sizedPdf(MAX_FILE_BYTES));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      purpose: 'entry',
      mime: 'application/pdf',
      size: MAX_FILE_BYTES,
      parse_status: 'done',
    });
    expect(f.rows.size).toBe(1);
  });

  it('AC-05-2 超过 10MB（10MB+1 与 12MB）的 PDF：413 PAYLOAD_TOO_LARGE → upload.too_large，不落库', async () => {
    expect(MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
    for (const size of [MAX_FILE_BYTES + 1, 12 * 1024 * 1024]) {
      const f = wire();
      const res = await upload('big.pdf', sizedPdf(size));
      expect(res.status, String(size)).toBe(413);
      const { raw, err } = await flatError(res);
      expect(raw.code, String(size)).toBe('PAYLOAD_TOO_LARGE');
      expect(raw.message, String(size)).toBe('file too large');
      expect(resolveError(err).key, String(size)).toBe('upload.too_large');
      expect(resolveError(err).text, String(size)).toBe('文件不能超过 10MB');
      expect(uploadErrorKey(err).key, String(size)).toBe('upload.too_large');
      expect(f.rows.size, String(size)).toBe(0);
      expect(f.objects.size, String(size)).toBe(0);
    }
  });
});
