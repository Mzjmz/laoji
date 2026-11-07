/** T74-02：exports 私有桶跨用户与 anon 拒绝。无本机 URL 时 gate() 跳过。不打印密钥。 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { gate, withUsers, type LocalDb } from './local';

const opened = gate();

/** 空 zip 的中央目录结尾。exports 只允许 application/zip。 */
const ZIP = Buffer.from([
  0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const TEXT = Buffer.from('t74-uploads\n');
const SLIDE = Buffer.from('t74-ppt');

type ObjectRow = { bucket: string; key: string; body: Buffer; contentType: string };

function anonClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function put(admin: SupabaseClient, item: ObjectRow): Promise<void> {
  const up = await admin.storage.from(item.bucket).upload(item.key, item.body, {
    contentType: item.contentType,
    upsert: false,
  });
  if (up.error) throw new Error(`${item.bucket} upload ${up.error.statusCode ?? 'failed'}`);
}

function fileNames(rows: { name: string }[] | null): string[] {
  return (rows ?? []).map((row) => row.name);
}

describe('exports 桶跨用户与 anon 拒绝', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;

  it('A 能下载自己的 zip，B 的下载、列表和上传被拒，anon 不能下载三个桶', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const stamp = crypto.randomUUID();
      const zipName = `${stamp}.zip`;
      const exportKey = `${a.id}/${zipName}`;
      const uploadKey = `${a.id}/${stamp}.txt`;
      const pptKey = `${a.id}/${stamp}.bin`;
      const intruder = `${a.id}/${crypto.randomUUID()}.zip`;
      const placed: ObjectRow[] = [
        { bucket: 'exports', key: exportKey, body: ZIP, contentType: 'application/zip' },
        { bucket: 'uploads', key: uploadKey, body: TEXT, contentType: 'text/plain' },
        { bucket: 'ppt', key: pptKey, body: SLIDE, contentType: 'application/octet-stream' },
      ];
      try {
        for (const item of placed) await put(admin, item);
        for (const item of placed) {
          const seeded = await admin.storage.from(item.bucket).download(item.key);
          if (seeded.error || !seeded.data) throw new Error(`${item.bucket} admin missing`);
        }

        const own = await a.client.storage.from('exports').download(exportKey);
        expect(own.error).toBeNull();
        if (!own.data) throw new Error('owner download empty');
        expect(Buffer.from(await own.data.arrayBuffer()).equals(ZIP)).toBe(true);

        const stolen = await b.client.storage.from('exports').download(exportKey);
        expect(stolen.data).toBeNull();
        expect(stolen.error).not.toBeNull();

        const listed = await b.client.storage.from('exports').list(a.id, { limit: 100 });
        expect(fileNames(listed.data)).not.toContain(zipName);
        expect(listed.error != null || fileNames(listed.data).length === 0).toBe(true);
        const seen = await a.client.storage.from('exports').list(a.id, { limit: 100 });
        expect(seen.error).toBeNull();
        expect(fileNames(seen.data)).toContain(zipName);

        const uploaded = await b.client.storage.from('exports').upload(intruder, ZIP, {
          contentType: 'application/zip',
          upsert: false,
        });
        expect(uploaded.data).toBeNull();
        expect(uploaded.error).not.toBeNull();
        const absent = await admin.storage.from('exports').download(intruder);
        expect(absent.data).toBeNull();

        const anon = anonClient(db);
        for (const item of placed) {
          const got = await anon.storage.from(item.bucket).download(item.key);
          expect(got.data, item.bucket).toBeNull();
          expect(got.error, item.bucket).not.toBeNull();
        }
      } finally {
        await admin.storage.from('exports').remove([exportKey, intruder]);
        await admin.storage.from('uploads').remove([uploadKey]);
        await admin.storage.from('ppt').remove([pptKey]);
      }
    });
  }, 60_000);
});
