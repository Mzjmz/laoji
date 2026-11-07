/** T71-02：默认真实客户端与真实 JWT。无本机 URL 时 gate() 跳过。不打印密钥。 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/v1/files/route';
import { POST as createPpt } from '@/app/api/v1/ppt/projects/route';
import { PATCH as patchPpt } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as generatePpt } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { POST as downloadLink } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import type { SupabaseClient } from '@supabase/supabase-js';
import { server } from '@/mocks/node';
import { setDeps } from '@/server/kb/context';
import { setPptDownloadClient, setPptDownloadDb } from '@/server/ppt/download';
import { setPptDb } from '@/server/ppt/projects';
import { PPT_BUCKET, pptObjectKey, setPptStorage } from '@/server/ppt/storage';
import { setResumeDeps } from '@/server/resume';
import { UPLOAD_BUCKET } from '@/server/resume/supabase-adapter';
import { gate, serviceClient, withUsers, type LocalDb } from './local';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void> | void> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(task);
  },
}));

const opened = gate();
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const FX = path.resolve(__dirname, '../fixtures/resume');
const sampleBytes = fs.readFileSync(path.join(FX, 'resume-redact-sample.md'));
const expectedText = fs.readFileSync(path.join(FX, 'resume-redact-expected.md'), 'utf8');
const OUTLINE = [
  { title: '开场', points: ['固定要点甲', '固定要点乙'] },
  { title: '方法', points: ['固定要点丙', '固定要点丁'] },
  { title: '收束', points: ['固定要点戊', '固定要点己'] },
];
const HIDDEN = ['extracted_text', 'resume_text_redacted', 'storage_key'] as const;
const UPLOAD_MARKER = '/object/uploads/';

type Body = {
  id?: string;
  code?: string;
  status?: string;
  url?: string;
  filename?: string;
  items?: { id?: string }[];
  details?: { reason?: string };
  redacted_count?: number;
  file_deleted_at?: string | null;
};
type Reply = { status: number; json: Body | null; text: string };
type Bare = (req: Request) => Promise<Response>;
type ProjectRoute = (
  req: Request,
  ctx: { params: Promise<{ projectId: string }> },
) => Promise<Response>;
type Proof = { key: string; bytes: Uint8Array; stranger: boolean };

let watchUpload: ((key: string) => Promise<void>) | null = null;
let fetchBusy = 0;
let restoreFetch: (() => void) | null = null;

function clearInjections(): void {
  setDeps(null);
  setResumeDeps(null);
  setPptStorage(null);
  setPptDownloadClient(null);
  setPptDownloadDb(null);
  setPptDb(null);
  bag.pending.length = 0;
}
function raise(op: string, code?: string): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}
function uploadsKey(raw: string): string | null {
  try {
    const pathname = decodeURIComponent(new URL(raw).pathname);
    const at = pathname.indexOf(UPLOAD_MARKER);
    return at < 0 ? null : pathname.slice(at + UPLOAD_MARKER.length) || null;
  } catch {
    return null;
  }
}
function assertClean(text: string, secret: string): void {
  if (secret && text.includes(secret)) throw new Error('response contains service role key');
  if (text.includes('files.local')) throw new Error('response contains files.local');
}
function assertLocal(url: string, api: string): void {
  const signed = new URL(url);
  if (signed.host !== new URL(api).host || !LOCAL_HOSTS.has(signed.hostname)) {
    throw new Error('signed url is not the local api host');
  }
}
async function bearer(client: SupabaseClient): Promise<string> {
  const session = await client.auth.getSession();
  const token = session.data.session?.access_token;
  if (session.error || !token) raise('session', session.error?.code);
  return token;
}
async function insertProfile(admin: SupabaseClient, userId: string): Promise<void> {
  const got = await admin.auth.admin.getUserById(userId);
  const email = got.data.user?.email;
  if (got.error || !email) raise('user', got.error?.code);
  const inserted = await admin.from('profile').insert({
    id: userId,
    email,
    agreed_terms_version: '2026-10-v1',
    agreed_at: new Date().toISOString(),
  });
  if (inserted.error) raise('profile', inserted.error.code);
}
async function dropEvents(admin: SupabaseClient, ids: string[]): Promise<void> {
  for (const id of ids) await admin.from('event').delete().eq('user_id', id);
}
function request(method: string, pathName: string, token: string, body?: unknown): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://127.0.0.1${pathName}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function send(res: Promise<Response>): Promise<Reply> {
  const response = await res;
  const text = await response.text();
  return { status: response.status, text, json: text ? (JSON.parse(text) as Body) : null };
}
async function call(
  route: Bare | ProjectRoute,
  method: string,
  pathName: string,
  token: string,
  body?: unknown,
  projectId?: string,
): Promise<Reply> {
  const req = request(method, pathName, token, body);
  const pending = projectId
    ? (route as ProjectRoute)(req, { params: Promise.resolve({ projectId }) })
    : (route as Bare)(req);
  return send(pending);
}
async function flush(): Promise<void> {
  for (const task of bag.pending.splice(0)) await task();
}
async function pptState(admin: SupabaseClient, id: string) {
  const q = admin.from('ppt_project').select('user_id,status,file_key').eq('id', id);
  const row = await q.single();
  if (row.error || !row.data) raise('ppt_project', row.error?.code);
  return row.data;
}
function pptRow(st: string, key: string | null, uid: string) {
  return { user_id: uid, status: st, file_key: key };
}

describe('简历与 PPT 默认 Storage 路由', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;

  beforeAll(() => {
    server.close();
    clearInjections();
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = requestUrl(input);
      const hostname = new URL(raw).hostname;
      if (!LOCAL_HOSTS.has(hostname)) throw new Error(`outbound ${hostname}`);
      const res = await orig(input, init);
      const rawMethod = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const uploading = rawMethod.toUpperCase() === 'POST' || rawMethod.toUpperCase() === 'PUT';
      const key = watchUpload && fetchBusy === 0 && res.ok && uploading ? uploadsKey(raw) : null;
      if (!watchUpload || !key) return res;
      fetchBusy += 1;
      try {
        await watchUpload(key);
      } finally {
        fetchBusy -= 1;
      }
      return res;
    }) as typeof fetch;
    restoreFetch = () => {
      globalThis.fetch = orig;
      watchUpload = null;
    };
  });
  afterAll(() => {
    clearInjections();
    restoreFetch?.();
  });

  it('POST /files 先写入 uploads 再删除，响应不含原文，B 看不到 A 的简历', async () => {
    clearInjections();
    await withUsers(db, async ({ admin, a, b }) => {
      const proofs: Proof[] = [];
      try {
        await insertProfile(admin, a.id);
        await insertProfile(admin, b.id);
        const tokenA = await bearer(a.client);
        const tokenB = await bearer(b.client);
        watchUpload = async (key) => {
          if (!key.startsWith(`${a.id}/`)) return;
          const got = await admin.storage.from(UPLOAD_BUCKET).download(key);
          if (got.error || !got.data) raise('proof', 'missing');
          const stolen = await b.client.storage.from(UPLOAD_BUCKET).download(key);
          const bytes = new Uint8Array(await got.data.arrayBuffer());
          proofs.push({ key, bytes, stranger: stolen.data != null });
        };
        const fd = new FormData();
        fd.set('file', new File([sampleBytes], 'cv.md'));
        fd.set('purpose', 'resume');
        const posted = await send(
          (POST as Bare)(
            new Request('http://127.0.0.1/api/v1/files', {
              method: 'POST',
              headers: { authorization: `Bearer ${tokenA}` },
              body: fd,
            }),
          ),
        );
        expect(proofs).toHaveLength(1);
        const proof = proofs[0] ?? raise('proof');
        expect(Buffer.from(proof.bytes).equals(sampleBytes)).toBe(true);
        expect(proof.stranger).toBe(false);
        expect(posted.status).toBe(201);
        expect(posted.json?.filename).toBe('cv.md');
        expect(posted.json).toMatchObject({ parse_status: 'done', redact_status: 'ok' });
        expect(posted.json?.redacted_count).toBeGreaterThan(0);
        expect(typeof posted.json?.file_deleted_at).toBe('string');
        for (const key of HIDDEN) expect(posted.json).not.toHaveProperty(key);
        for (const bit of [proof.key, 'zhangwei.dev@example.com', '310115199506121234']) {
          expect(posted.text.includes(bit)).toBe(false);
        }
        const id = posted.json?.id ?? raise('upload', posted.json?.code);
        const row = await admin.from('upload_file').select('*').eq('id', id).single();
        if (row.error || !row.data) raise('upload_file', row.error?.code);
        expect(row.data.user_id).toBe(a.id);
        expect(row.data.parse_status).toBe('done');
        expect(row.data.redact_status).toBe('ok');
        expect(row.data.extracted_text).toBeNull();
        expect(row.data.resume_text_redacted).toBe(expectedText);
        expect(row.data.storage_key).toBe(proof.key);
        expect(typeof row.data.file_deleted_at).toBe('string');
        const gone = await admin.storage.from(UPLOAD_BUCKET).download(proof.key);
        expect(gone.data).toBeNull();
        expect(gone.error).not.toBeNull();
        const hidden = await b.client.from('upload_file').select('id').eq('id', id);
        expect(hidden.error).toBeNull();
        expect(hidden.data ?? []).toEqual([]);
        const listA = await call(GET, 'GET', '/api/v1/files?purpose=resume', tokenA);
        const listB = await call(GET, 'GET', '/api/v1/files?purpose=resume', tokenB);
        expect([listA.status, listB.status]).toEqual([200, 200]);
        expect(listA.json?.items?.map((item) => item.id)).toContain(id);
        expect(listB.json?.items?.map((item) => item.id) ?? []).not.toContain(id);
        expect(listB.text.includes(proof.key)).toBe(false);
      } finally {
        watchUpload = null;
        const keys = proofs.map((item) => item.key);
        if (keys.length > 0) await admin.storage.from(UPLOAD_BUCKET).remove(keys);
        await dropEvents(admin, [a.id, b.id]);
      }
    });
  }, 60_000);
  it('PPT_REPO=supabase 生成后签名下载与桶内对象一致，B 被拒，缺对象走 file_deleted', async () => {
    const prev = process.env.PPT_REPO;
    process.env.PPT_REPO = 'supabase';
    clearInjections();
    const tpl = serviceClient(db).from('ppt_template');
    const existed = await tpl.select('id').eq('id', 'candy_purple').maybeSingle();
    if (existed.error) raise('template', existed.error.code);
    const seeded = !existed.data;
    if (seeded) {
      const inserted = await tpl.insert({ id: 'candy_purple', name: '糖果紫', is_active: true });
      if (inserted.error) raise('template', inserted.error.code);
    }
    try {
      await withUsers(db, async ({ admin, a, b }) => {
        let objectKey = '';
        try {
          await insertProfile(admin, a.id);
          await insertProfile(admin, b.id);
          const tokenA = await bearer(a.client);
          const tokenB = await bearer(b.client);
          const conv = await a.client
            .from('conversation')
            .insert({ user_id: a.id, type: 'reading', book_title: '固定大纲' })
            .select('id')
            .single();
          const conversationId = conv.data?.id;
          if (conv.error || !conversationId) raise('conversation', conv.error?.code);
          const created = await call(createPpt, 'POST', '/api/v1/ppt/projects', tokenA, {
            conversation_id: conversationId,
          });
          if (created.status !== 201) raise('create', created.json?.code);
          const projectId = created.json?.id ?? raise('create', created.json?.code);
          objectKey = pptObjectKey(a.id, projectId);
          const projectPath = `/api/v1/ppt/projects/${projectId}`;
          const hit = (route: ProjectRoute, m: string, s: string, token: string, body?: unknown) =>
            call(route, m, `${projectPath}${s}`, token, body, projectId);
          const patched = await hit(patchPpt, 'PATCH', '', tokenA, {
            outline: OUTLINE,
            template_id: 'candy_purple',
          });
          if (patched.status !== 200) raise('patch', patched.json?.code);
          const started = await hit(generatePpt, 'POST', '/generate', tokenA);
          if (started.status !== 202) raise('generate', started.json?.code);
          expect(started.json?.status).toBe('generating');
          expect(await pptState(admin, projectId)).toEqual(pptRow('generating', null, a.id));
          expect(bag.pending).toHaveLength(1);
          await flush();
          expect(await pptState(admin, projectId)).toEqual(pptRow('succeeded', objectKey, a.id));
          const stored = await admin.storage.from(PPT_BUCKET).download(objectKey);
          if (stored.error || !stored.data) raise('ppt object', 'missing');
          const storedBytes = new Uint8Array(await stored.data.arrayBuffer());
          expect(storedBytes.byteLength).toBeGreaterThan(0);
          expect([storedBytes[0], storedBytes[1]]).toEqual([0x50, 0x4b]);
          const link = await hit(downloadLink, 'POST', '/download-link', tokenA);
          if (link.status !== 200) raise('download-link', link.json?.code);
          const signedUrl = link.json?.url ?? raise('download-link', link.json?.code);
          assertClean(link.text, db.service);
          assertLocal(signedUrl, db.url);
          const downloaded = await fetch(signedUrl);
          if (!downloaded.ok) raise('http get', String(downloaded.status));
          const gotBytes = new Uint8Array(await downloaded.arrayBuffer());
          expect(Buffer.from(gotBytes).equals(Buffer.from(storedBytes))).toBe(true);
          expect(sha(gotBytes)).toBe(sha(storedBytes));
          const foreign = await hit(downloadLink, 'POST', '/download-link', tokenB);
          expect(foreign.status).toBe(404);
          expect(foreign.json?.code).toBe('NOT_FOUND');
          const removed = await admin.storage.from(PPT_BUCKET).remove([objectKey]);
          if (removed.error) raise('remove');
          const missing = await hit(downloadLink, 'POST', '/download-link', tokenA);
          expect(missing.status).toBe(410);
          expect(missing.json).toMatchObject({ code: 'GONE', details: { reason: 'file_deleted' } });
          assertClean(missing.text, db.service);
        } finally {
          if (objectKey) await admin.storage.from(PPT_BUCKET).remove([objectKey]);
          await dropEvents(admin, [a.id, b.id]);
        }
      });
    } finally {
      if (seeded) await tpl.delete().eq('id', 'candy_purple');
      if (prev === undefined) delete process.env.PPT_REPO;
      else process.env.PPT_REPO = prev;
      clearInjections();
    }
  }, 90_000);
});
