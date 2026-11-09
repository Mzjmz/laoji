import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/files/route';
import { toApiError } from '@/lib/api/client';
import { resolveError } from '@/lib/errors';
import { uploadErrorKey } from '@/lib/knowledge/organize-errors';
import { setResumeDeps } from '@/server/resume';
import { makeLogger } from '@/server/resume/safe-log';
import { makeFakes } from './fakes';

// 路由已改为 @/server/kb/context。约定同 routes.test.ts：Bearer t-<userId> 即该用户。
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
const text = (s: string) => new TextEncoder().encode(s);
const bytes = (...ns: number[]) => Uint8Array.from(ns);

type Purpose = 'entry' | 'reading' | 'resume' | 'jd';
const PAYLOADS: { name: string; purpose: Purpose; filename: string; body: Uint8Array }[] = [
  {
    name: 'html-script',
    purpose: 'resume',
    filename: 'evil.pdf',
    body: text('<html><script>alert(1)</script></html>'),
  },
  {
    name: 'png',
    purpose: 'resume',
    filename: 'scan.pdf',
    body: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  },
  {
    name: 'zip',
    purpose: 'jd',
    filename: 'pack.pdf',
    body: bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00),
  },
  {
    name: 'jpeg',
    purpose: 'entry',
    filename: 'photo.PDF',
    body: bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46),
  },
  {
    name: 'gif',
    purpose: 'reading',
    filename: 'anim.Pdf',
    body: text('GIF89a'),
  },
  {
    name: 'plain',
    purpose: 'resume',
    filename: 'notes.pdf',
    body: text('hello resume'),
  },
  {
    name: 'short-header',
    purpose: 'resume',
    filename: 'partial.pdf',
    body: text('%PDF'),
  },
  {
    name: 'bom-then-pdf',
    purpose: 'jd',
    filename: 'bom.pdf',
    body: bytes(0xef, 0xbb, 0xbf, 0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34),
  },
  {
    name: 'svg-onload',
    purpose: 'entry',
    filename: 'icon.pdf',
    body: text('<svg onload=alert(1)></svg>'),
  },
  {
    name: 'lowercase-header',
    purpose: 'resume',
    filename: 'lower.pdf',
    body: text('%pdf-1.7\nnot a pdf'),
  },
];

function wire() {
  const f = makeFakes();
  setResumeDeps({
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (u) => `${u}/x`,
  });
  return f;
}

function fileBytes(body: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(body.byteLength);
  new Uint8Array(copy).set(body);
  return copy;
}

function upload(purpose: Purpose, filename: string, body: Uint8Array) {
  const fd = new FormData();
  fd.set('file', new File([fileBytes(body)], filename));
  fd.set('purpose', purpose);
  return POST(
    new Request('http://localhost/api/v1/files', {
      method: 'POST',
      body: fd,
      headers: { authorization: `Bearer t-${U1}` },
    }),
    undefined as never,
  );
}

afterEach(() => setResumeDeps(null));

describe('AC-G-7 POST /files 魔数', () => {
  it('AC-G-7 扩展名是 .pdf 但文件头不是 PDF：415 UNSUPPORTED_FILE_TYPE 且不落库', async () => {
    expect(PAYLOADS.length).toBeGreaterThanOrEqual(5);
    for (const p of PAYLOADS) {
      const f = wire();
      const res = await upload(p.purpose, p.filename, p.body);
      expect(res.status, p.name).toBe(415);
      const raw = (await res.json()) as { code?: unknown; error?: unknown };
      expect(raw, p.name).toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });
      expect(raw.error, p.name).toBeUndefined();
      expect(f.rows.size, p.name).toBe(0);
      expect(f.objects.size, p.name).toBe(0);
    }
  });

  it('AC-G-7 以 %PDF- 开头的文件不是 bad_type', async () => {
    const f = wire();
    const res = await upload('entry', 'real.pdf', text(`%PDF-1.4\n${'x'.repeat(40)}`));
    expect(res.status).toBe(201);
    expect(f.rows.size).toBe(1);
    expect([...f.rows.values()][0]).toMatchObject({
      mime: 'application/pdf',
      parse_status: 'done',
    });
  });

  it('AC-G-7 伪装 PDF 应解析为 upload.bad_type', async () => {
    expect(PAYLOADS.length).toBeGreaterThanOrEqual(5);
    for (const p of PAYLOADS) {
      wire();
      const res = await upload(p.purpose, p.filename, p.body);
      expect(res.status, p.name).toBe(415);
      const raw = (await res.clone().json()) as { code?: unknown; message?: unknown };
      // openapi Error 是扁平 { code, message }。客户端 toApiError 只认顶层 code。
      expect(raw, p.name).toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });
      const err = await toApiError(res);
      expect(resolveError(err).key, p.name).toBe('upload.bad_type');
      expect(uploadErrorKey(err, 'pdf').key, p.name).toBe('upload.bad_type');
    }
  });
});
