import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { sweepParseFailedOriginals } from '@/server/resume/cleanup';
import { listSharedResumes, type ResumeListDb } from '@/server/resume/list';
import type { FileRepo, FileStorage, UploadFileRow } from '@/server/resume/ports';
import { makeLogger } from '@/server/resume/safe-log';
import { supabaseFileRepo, supabaseStorage, UPLOAD_BUCKET } from '@/server/resume/supabase-adapter';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：upload_file 插入/读回、parse_status 流转、listSharedResumes 只回本人且倒序。
 * 本机 uploads：23h59m 保留，满 24h 删原文件并写 file_deleted_at；删除失败 delete_attempts 加 1。
 * 跨用户读写被拒。不出网。没有本机 URL 时 gate() 跳过。只清理本次用户和对象。
 */
const opened = gate();
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const T0 = Date.parse('2026-10-01T00:00:00.000Z');
const BODY = new TextEncoder().encode('cv');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
type NewRow = Omit<UploadFileRow, 'id' | 'created_at'>;
type Users = Parameters<Parameters<typeof withUsers>[1]>[0];

function asList(client: SupabaseClient): ResumeListDb {
  return client as unknown as ResumeListDb;
}

function draft(userId: string, over: Partial<NewRow> = {}): NewRow {
  const row: NewRow = {
    user_id: userId,
    purpose: 'resume',
    filename: 'cv.txt',
    mime: 'text/plain',
    size: BODY.byteLength,
    storage_key: `${userId}/${crypto.randomUUID()}.txt`,
    parse_status: 'pending',
    extracted_text: null,
    extracted_text_len: null,
    resume_text_redacted: null,
    redact_status: null,
    redacted_count: 0,
    parse_fail_reason: null,
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    delete_attempts: 0,
    ...over,
  };
  row.user_id = userId;
  return row;
}

function sweepOf(repo: FileRepo, storage: FileStorage, logs: string[]) {
  return { repo, storage, log: makeLogger((line) => logs.push(line)) };
}

// authenticated 的 remove 删 0 个对象且不报错。本机 API 拒绝这个客户端时，桶仍是 uploads。
function rejectedStorage(url: string): FileStorage {
  const client = createClient(url, 'not-a-real-jwt', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return supabaseStorage(client);
}
async function stamp(admin: SupabaseClient, id: string, iso: string): Promise<void> {
  const res = await admin.from('upload_file').update({ created_at: iso }).eq('id', id);
  if (res.error) throw new Error(`created_at ${res.error.code ?? 'failed'}`);
}
async function put(storage: FileStorage, key: string, mime: string): Promise<void> {
  await storage.put(key, BODY, mime);
}
async function stored(admin: SupabaseClient, key: string): Promise<boolean> {
  const got = await admin.storage.from(UPLOAD_BUCKET).download(key);
  return got.error == null && got.data != null;
}
function at(ms: number): string {
  return new Date(ms).toISOString();
}
async function withBucket(db: LocalDb, fn: (ctx: Users & { keys: string[] }) => Promise<void>) {
  await withUsers(db, async (ctx) => {
    const keys: string[] = [];
    try {
      await fn({ ...ctx, keys });
    } finally {
      if (keys.length > 0) await ctx.admin.storage.from(UPLOAD_BUCKET).remove(keys);
    }
  });
}

describe('简历上传文件真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  let restoreFetch: (() => void) | null = null;

  beforeAll(() => {
    server.close();
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let hostname = '';
      try {
        hostname = new URL(raw).hostname;
      } catch {
        throw new Error('outbound');
      }
      if (!LOCAL_HOSTS.has(hostname)) throw new Error(`outbound ${hostname}`);
      return orig(input, init);
    }) as typeof fetch;
    restoreFetch = () => {
      globalThis.fetch = orig;
    };
  });
  afterAll(() => restoreFetch?.());

  it('插入后读回，parse_status 转到 failed、scanned_pdf、done', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = supabaseFileRepo(a.client);
      const pending = await repo.insertUploadFile(draft(a.id));
      expect(await repo.getUploadFile(a.id, pending.id)).toMatchObject({
        id: pending.id,
        user_id: a.id,
        filename: 'cv.txt',
        mime: 'text/plain',
        size: BODY.byteLength,
        storage_key: pending.storage_key,
        parse_status: 'pending',
        redact_status: null,
        file_deleted_at: null,
        delete_attempts: 0,
      });
      expect(
        await repo.updateUploadFile(a.id, pending.id, {
          parse_status: 'failed',
          parse_fail_reason: 'corrupt',
        }),
      ).toMatchObject({ parse_status: 'failed', parse_fail_reason: 'corrupt' });
      expect(await repo.getUploadFile(a.id, pending.id)).toMatchObject({
        parse_status: 'failed',
        parse_fail_reason: 'corrupt',
        redact_status: null,
        file_deleted_at: null,
        delete_attempts: 0,
      });

      const scanned = await repo.insertUploadFile(
        draft(a.id, { filename: 'scan.pdf', mime: 'application/pdf' }),
      );
      const scannedPatch = {
        parse_status: 'scanned_pdf' as const,
        parse_fail_reason: 'scanned' as const,
      };
      expect(await repo.updateUploadFile(a.id, scanned.id, scannedPatch)).toMatchObject(
        scannedPatch,
      );
      expect(await repo.getUploadFile(a.id, scanned.id)).toMatchObject(scannedPatch);

      const parsed = await repo.insertUploadFile(draft(a.id, { filename: 'done.txt' }));
      const text = 'parsed text';
      const donePatch = {
        parse_status: 'done' as const,
        extracted_text: text,
        extracted_text_len: text.length,
      };
      expect(await repo.updateUploadFile(a.id, parsed.id, donePatch)).toMatchObject({
        ...donePatch,
        redact_status: null,
      });
      expect(await repo.getUploadFile(a.id, parsed.id)).toMatchObject({
        ...donePatch,
        parse_fail_reason: null,
        file_deleted_at: null,
      });
    });
  }, 60_000);

  it('listSharedResumes 只返回本人已脱敏简历，按 created_at 倒序', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const own = supabaseFileRepo(a.client);
      const other = supabaseFileRepo(b.client);
      const shared = (userId: string, filename: string) =>
        draft(userId, {
          filename,
          parse_status: 'done',
          redact_status: 'ok',
          resume_text_redacted: filename,
        });
      const newer = await own.insertUploadFile(shared(a.id, 'new.txt'));
      const mid = await own.insertUploadFile(shared(a.id, 'mid.txt'));
      const older = await own.insertUploadFile(shared(a.id, 'old.txt'));
      const removed = await own.insertUploadFile(
        draft(a.id, {
          ...shared(a.id, 'gone.txt'),
          resume_text_redacted: null,
          resume_deleted_at: at(T0),
        }),
      );
      const redactFailed = await own.insertUploadFile(
        draft(a.id, {
          filename: 'redact-failed.txt',
          parse_status: 'done',
          redact_status: 'failed',
          redact_fail_reason: 'timeout',
        }),
      );
      const stillPending = await own.insertUploadFile(draft(a.id, { filename: 'pending.txt' }));
      const jd = await own.insertUploadFile(
        draft(a.id, {
          filename: 'jd.txt',
          purpose: 'jd',
          parse_status: 'done',
          extracted_text: 'jd',
        }),
      );
      const theirs = await other.insertUploadFile(shared(b.id, 'theirs.txt'));
      await stamp(admin, newer.id, at(T0 + 2 * DAY_MS));
      await stamp(admin, mid.id, at(T0 + DAY_MS));
      await stamp(admin, older.id, at(T0));
      await stamp(admin, theirs.id, at(T0 + 3 * DAY_MS));

      const items = await listSharedResumes(a.id, asList(admin));
      expect(items.map((item) => item.id)).toEqual([newer.id, mid.id, older.id]);
      expect(items.map((item) => item.filename)).toEqual(['new.txt', 'mid.txt', 'old.txt']);
      expect(items.map((item) => Date.parse(item.created_at))).toEqual([
        T0 + 2 * DAY_MS,
        T0 + DAY_MS,
        T0,
      ]);
      expect(Object.keys(items[0] ?? {}).sort()).toEqual(['created_at', 'filename', 'id']);
      const hidden = new Set([removed.id, redactFailed.id, stillPending.id, jd.id, theirs.id]);
      expect(items.some((item) => hidden.has(item.id))).toBe(false);
      expect((await listSharedResumes(b.id, asList(admin))).map((item) => item.id)).toEqual([
        theirs.id,
      ]);
      expect(await listSharedResumes(a.id, asList(b.client))).toEqual([]);
      expect(await listSharedResumes(b.id, asList(a.client))).toEqual([]);
    });
  }, 60_000);

  it('解析失败原文件 23h59m 保留，满 24h 删除并写 file_deleted_at', async () => {
    await withBucket(db, async ({ admin, a, keys }) => {
      const repo = supabaseFileRepo(a.client);
      const storage = supabaseStorage(admin);
      const oldFailed = await repo.insertUploadFile(
        draft(a.id, {
          filename: 'old-fail.txt',
          parse_status: 'failed',
          parse_fail_reason: 'corrupt',
        }),
      );
      const oldScanned = await repo.insertUploadFile(
        draft(a.id, {
          filename: 'old-scan.pdf',
          mime: 'application/pdf',
          parse_status: 'scanned_pdf',
          parse_fail_reason: 'scanned',
        }),
      );
      const young = await repo.insertUploadFile(
        draft(a.id, {
          filename: 'young-fail.txt',
          parse_status: 'failed',
          parse_fail_reason: 'timeout',
        }),
      );
      const done = await repo.insertUploadFile(
        draft(a.id, { filename: 'done.txt', parse_status: 'done', redact_status: 'pending' }),
      );
      const rows = [
        [oldFailed, 'text/plain', T0],
        [oldScanned, 'application/pdf', T0],
        [young, 'text/plain', T0 + MINUTE_MS],
        [done, 'text/plain', T0],
      ] as const;
      for (const [row, mime, created] of rows) {
        keys.push(row.storage_key);
        await put(storage, row.storage_key, mime);
        await stamp(admin, row.id, at(created));
      }

      const early = new Date(T0 + 23 * HOUR_MS + 59 * MINUTE_MS);
      expect(await sweepParseFailedOriginals(sweepOf(repo, storage, []), early)).toBe(0);
      for (const [row] of rows) {
        expect(await stored(admin, row.storage_key)).toBe(true);
        expect(await repo.getUploadFile(a.id, row.id)).toMatchObject({
          file_deleted_at: null,
          delete_attempts: 0,
        });
      }

      const due = new Date(T0 + DAY_MS);
      const dueLogs: string[] = [];
      expect(await sweepParseFailedOriginals(sweepOf(repo, storage, dueLogs), due)).toBe(2);
      for (const row of [oldFailed, oldScanned]) {
        const got = await repo.getUploadFile(a.id, row.id);
        expect(Math.abs(Date.now() - Date.parse(got?.file_deleted_at ?? ''))).toBeLessThan(
          2 * MINUTE_MS,
        );
        expect(got).toMatchObject({ delete_attempts: 0, redact_status: null });
        expect(await stored(admin, row.storage_key)).toBe(false);
      }
      expect(await repo.getUploadFile(a.id, young.id)).toMatchObject({
        parse_status: 'failed',
        file_deleted_at: null,
        delete_attempts: 0,
      });
      expect(await stored(admin, young.storage_key)).toBe(true);
      expect(await repo.getUploadFile(a.id, done.id)).toMatchObject({
        parse_status: 'done',
        redact_status: 'pending',
        file_deleted_at: null,
      });
      expect(await stored(admin, done.storage_key)).toBe(true);
      expect(await sweepParseFailedOriginals(sweepOf(repo, storage, []), due)).toBe(0);
      expect(dueLogs.some((line) => line.includes('resume_file_delete_failed'))).toBe(false);
    });
  }, 60_000);

  it('Storage 删除失败时 delete_attempts 加 1，原文件还在', async () => {
    await withBucket(db, async ({ admin, a, keys }) => {
      const repo = supabaseFileRepo(a.client);
      const row = await repo.insertUploadFile(
        draft(a.id, {
          filename: 'stuck.txt',
          parse_status: 'failed',
          parse_fail_reason: 'unsupported',
        }),
      );
      keys.push(row.storage_key);
      await put(supabaseStorage(admin), row.storage_key, 'text/plain');
      await stamp(admin, row.id, at(T0));
      expect(await stored(admin, row.storage_key)).toBe(true);
      const logs: string[] = [];
      expect(
        await sweepParseFailedOriginals(
          sweepOf(repo, rejectedStorage(db.url), logs),
          new Date(T0 + DAY_MS),
        ),
      ).toBe(0);
      expect(await repo.getUploadFile(a.id, row.id)).toMatchObject({
        parse_status: 'failed',
        file_deleted_at: null,
        delete_attempts: 1,
      });
      expect(await stored(admin, row.storage_key)).toBe(true);
      expect(
        logs.some((line) => line.includes('resume_file_delete_failed') && line.includes(row.id)),
      ).toBe(true);
    });
  }, 60_000);

  it('跨用户读写 upload_file 和 uploads 被拒绝', async () => {
    await withBucket(db, async ({ admin, a, b, keys }) => {
      const own = supabaseFileRepo(a.client);
      const other = supabaseFileRepo(b.client);
      const row = await own.insertUploadFile(draft(a.id, { filename: 'mine.txt' }));
      keys.push(row.storage_key);
      await put(supabaseStorage(admin), row.storage_key, 'text/plain');
      expect(await other.getUploadFile(a.id, row.id)).toBeNull();
      expect(await other.getUploadFile(b.id, row.id)).toBeNull();
      await expect(
        other.updateUploadFile(a.id, row.id, { filename: 'stolen.txt' }),
      ).rejects.toThrow(/^db error PGRST116$/);
      await expect(other.insertUploadFile(draft(a.id, { filename: 'stolen.txt' }))).rejects.toThrow(
        /^db error 42501$/,
      );
      await other.deleteUploadFileRow(a.id, row.id);
      expect(await own.getUploadFile(a.id, row.id)).toMatchObject({
        filename: 'mine.txt',
        parse_status: 'pending',
        user_id: a.id,
      });
      await expect(
        supabaseStorage(b.client).put(`${a.id}/${crypto.randomUUID()}.txt`, BODY, 'text/plain'),
      ).rejects.toThrow('storage put failed');
      const stolen = await b.client.storage.from(UPLOAD_BUCKET).download(row.storage_key);
      expect(stolen.data).toBeNull();
      expect(stolen.error).not.toBeNull();
      const kept = await a.client.storage.from(UPLOAD_BUCKET).download(row.storage_key);
      expect(kept.error).toBeNull();
      expect(kept.data).not.toBeNull();
    });
  }, 60_000);
});
