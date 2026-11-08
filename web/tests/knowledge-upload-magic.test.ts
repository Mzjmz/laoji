// node 环境：真实 multipart（FormData + File）打 MSW 总入口。
// prep 先匹配：resume / jd 留在 prep。无场景的 entry / reading 落到 knowledge。
import { describe, expect, it } from 'vitest';
import { toApiError } from '@/lib/api/client';
import { t } from '@/lib/i18n';
import { uploadErrorKey } from '@/lib/knowledge/organize-errors';

const FILES = '/api/v1/files';
type Purpose = 'entry' | 'reading' | 'resume' | 'jd';

function pdfWithPage(text: string) {
  const stream = `BT (${text}) Tj ET`;
  return [
    '%PDF-1.4',
    '1 0 obj << /Type /Page /Contents 2 0 R >> endobj',
    `2 0 obj << /Length ${stream.length} >> stream`,
    stream,
    'endstream endobj',
    '%%EOF',
  ].join('\n');
}

function fileOf(name: string, body: BlobPart, type = 'application/pdf') {
  return new File([body], name, { type });
}

async function post(purpose: Purpose, file: File) {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('purpose', purpose);
  const res = await fetch(FILES, { method: 'POST', body: fd });
  const raw = (await res.clone().json()) as {
    code?: string;
    details?: { ext?: string };
    parse_status?: string;
    parse_fail_reason?: string | null;
    filename?: string;
  };
  return { res, raw };
}

const HTML = '<html><script>alert(1)</script></html>';
const DENSE = pdfWithPage('a'.repeat(20));
const SPARSE = pdfWithPage('a'.repeat(19));

describe('AC-G-7 MSW 上传魔数', () => {
  it('AC-G-7 entry/reading 伪 PDF 为 415，details.ext 映射 upload.bad_type', async () => {
    const cases: { purpose: Purpose; name: string; body: BlobPart; type?: string }[] = [
      { purpose: 'entry', name: 'notes.pdf', body: HTML, type: 'application/pdf' },
      { purpose: 'reading', name: 'notes.pdf', body: HTML, type: 'text/html' },
      { purpose: 'entry', name: 'empty.pdf', body: '' },
      { purpose: 'reading', name: 'short.pdf', body: '%PDF' },
      { purpose: 'entry', name: 'lower.pdf', body: '%pdf-1.4\nnot a pdf' },
      {
        purpose: 'reading',
        name: 'bom.pdf',
        body: new Uint8Array([0xef, 0xbb, 0xbf, 0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
      },
      { purpose: 'entry', name: 'junk.pdf', body: 'xxxx%PDF-1.4' },
      { purpose: 'reading', name: 'scanned.pdf', body: 'x', type: 'application/pdf' },
      {
        purpose: 'entry',
        name: 'photo.PDF',
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      },
      { purpose: 'entry', name: 'page.pdf', body: `<html>${pdfWithPage('a'.repeat(40))}` },
    ];
    for (const c of cases) {
      const { res, raw } = await post(c.purpose, fileOf(c.name, c.body, c.type));
      expect(res.status, `${c.purpose} ${c.name}`).toBe(415);
      expect(raw, `${c.purpose} ${c.name}`).toMatchObject({
        code: 'UNSUPPORTED_FILE_TYPE',
        details: { ext: 'pdf' },
      });
      expect(raw.code, c.name).not.toBe('SCANNED_PDF');
      const mapped = uploadErrorKey(await toApiError(res), 'other');
      expect(mapped, c.name).toEqual({ key: 'upload.bad_type', vars: { ext: 'pdf' } });
      expect(t(mapped.key, mapped.vars)).toBe(t('upload.bad_type', { ext: 'pdf' }));
    }
  });

  it('AC-G-7 合法 PDF 保持原行为，md/txt 仍可上传', async () => {
    for (const purpose of ['entry', 'reading'] as const) {
      const dense = await post(purpose, fileOf('notes.pdf', DENSE, 'text/plain'));
      expect(dense.res.status, purpose).toBe(201);
      expect(dense.raw.parse_status, purpose).toBe('done');
      expect(dense.raw.filename, purpose).toBe('notes.pdf');

      const named = await post(purpose, fileOf('scanned.pdf', DENSE, 'application/octet-stream'));
      expect(named.res.status, `${purpose} scanned-name`).toBe(201);
      expect(named.raw.parse_status, `${purpose} scanned-name`).toBe('done');

      const sparse = await post(purpose, fileOf('page.pdf', SPARSE));
      expect(sparse.res.status, `${purpose} sparse`).toBe(422);
      expect(sparse.raw.code, `${purpose} sparse`).toBe('SCANNED_PDF');

      const headerOnly = await post(purpose, fileOf('short-real.pdf', '%PDF-1.4\n'));
      expect(headerOnly.res.status, `${purpose} header`).toBe(201);
      expect(headerOnly.raw.parse_status, `${purpose} header`).toBe('failed');
      expect(headerOnly.raw.parse_fail_reason, `${purpose} header`).toBe('corrupt');
    }
    const md = await post('entry', fileOf('a.md', 'hello', 'text/markdown'));
    expect(md.res.status).toBe(201);
    expect(md.raw.parse_status).toBe('done');
    const txt = await post('reading', fileOf('a.txt', 'hello', 'text/plain'));
    expect(txt.res.status).toBe(201);
    expect(txt.raw.parse_status).toBe('done');
  });

  it('AC-G-7 超过 10MB 仍是 413，先于魔数', async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    const { res, raw } = await post('entry', fileOf('big.pdf', big, 'application/pdf'));
    expect(res.status).toBe(413);
    expect(raw.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('AC-G-7 prep 的 resume/jd 伪 PDF 仍是 415，合法头仍接受', async () => {
    for (const purpose of ['resume', 'jd'] as const) {
      const bad = await post(purpose, fileOf('notes.pdf', HTML, 'application/pdf'));
      expect(bad.res.status, purpose).toBe(415);
      expect(bad.raw, purpose).toMatchObject({
        code: 'UNSUPPORTED_FILE_TYPE',
        details: { ext: 'pdf' },
      });
      const mapped = uploadErrorKey(await toApiError(bad.res), 'other');
      expect(mapped, purpose).toEqual({ key: 'upload.bad_type', vars: { ext: 'pdf' } });
      const ok = await post(purpose, fileOf('real.pdf', DENSE));
      expect(ok.res.status, purpose).toBe(201);
    }
  });
});
