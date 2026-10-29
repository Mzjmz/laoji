/**
 * 真库：头像文件。经 createSupabaseAvatarRecords（src/server/profile/files.ts）。
 * 上传并绑定后，upload_file 与 profile.avatar_file_id 指向同一行，avatar_url 仍为空。
 * 再次绑定后 profile 指向新行。旧行软删和旧对象清理目前没有发生，标 it.fails。
 * 别的登录用户不能读写这行，也不能把 user_id 写成对方。
 * 超过 2MB 或非 jpeg/png 以既有 INTERNAL_ERROR 拒绝，真库不落行。
 * 不重复 tests/server/profile/files.test.ts 的假库分支。没有本机 URL 时 gate() 跳过。
 * 只删除本次创建的用户，并清掉本次写入的 avatars 对象。不打印密钥。
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { server } from '@/mocks/node';
import { HttpError } from '@/server/http/respond';
import { createSupabaseAvatarRecords, type AvatarDb } from '@/server/profile/files';
import { AVATAR_FILE_PURPOSE, AVATAR_MAX_BYTES, type NewAvatarFile } from '@/server/profile/port';
import { gate, withUsers, type LocalDb } from './local';

const opened = gate();

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

type StoredFile = {
  id: string;
  user_id: string;
  filename: string;
  mime: string;
  size: number;
  storage_key: string;
  purpose: string;
  parse_status: string;
  file_deleted_at: string | null;
};

type AvatarPointer = {
  avatar_file_id: string | null;
  avatar_url: string | null;
};

function recordsOf(admin: SupabaseClient) {
  return createSupabaseAvatarRecords(admin as unknown as AvatarDb);
}

function avatarFile(userId: string, ext: 'jpg' | 'png', size: number): NewAvatarFile {
  const filename = `${crypto.randomUUID()}.${ext}`;
  return {
    userId,
    filename,
    mime: ext === 'jpg' ? 'image/jpeg' : 'image/png',
    size,
    storageKey: `${userId}/${filename}`,
  };
}

async function ensureProfile(admin: SupabaseClient, userId: string) {
  const saved = await admin.from('profile').upsert(
    {
      id: userId,
      email: `p.${userId}@example.com`,
      agreed_terms_version: 'v1',
      agreed_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  );
  if (saved.error) throw new Error(`profile ${saved.error.code ?? 'failed'}`);
}

async function putObject(admin: SupabaseClient, path: string, ext: 'jpg' | 'png') {
  const uploaded = await admin.storage.from('avatars').upload(path, ext === 'jpg' ? JPEG : PNG, {
    contentType: ext === 'jpg' ? 'image/jpeg' : 'image/png',
    upsert: false,
  });
  if (uploaded.error) throw new Error('storage upload failed');
}

async function objectNames(admin: SupabaseClient, userId: string): Promise<string[]> {
  const listed = await admin.storage.from('avatars').list(userId, { limit: 100 });
  if (listed.error) throw new Error('storage list failed');
  return (listed.data ?? []).map((item) => item.name);
}

async function fileOf(admin: SupabaseClient, id: string): Promise<StoredFile> {
  const read = await admin
    .from('upload_file')
    .select('id,user_id,filename,mime,size,storage_key,purpose,parse_status,file_deleted_at')
    .eq('id', id)
    .single();
  if (read.error || !read.data) throw new Error(`upload_file ${read.error?.code ?? 'missing'}`);
  return read.data as StoredFile;
}

async function pointerOf(admin: SupabaseClient, userId: string): Promise<AvatarPointer> {
  const read = await admin
    .from('profile')
    .select('avatar_file_id,avatar_url')
    .eq('id', userId)
    .single();
  if (read.error || !read.data) throw new Error(`profile ${read.error?.code ?? 'missing'}`);
  return read.data as AvatarPointer;
}

async function withAvatarUsers(
  db: LocalDb,
  fn: (ctx: {
    admin: SupabaseClient;
    a: { id: string; client: SupabaseClient };
    b: { id: string; client: SupabaseClient };
    paths: string[];
  }) => Promise<void>,
) {
  await withUsers(db, async ({ admin, a, b }) => {
    const paths: string[] = [];
    try {
      await ensureProfile(admin, a.id);
      await ensureProfile(admin, b.id);
      await fn({ admin, a, b, paths });
    } finally {
      if (paths.length > 0) await admin.storage.from('avatars').remove(paths);
    }
  });
}

describe('头像文件真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('上传绑定后 upload_file 与 profile.avatar_file_id 指向同一行', async () => {
    await withAvatarUsers(db, async ({ admin, a, paths }) => {
      const row = avatarFile(a.id, 'jpg', 128);
      paths.push(row.storageKey);
      await putObject(admin, row.storageKey, 'jpg');
      const records = recordsOf(admin);
      const saved = await records.insertFile(row);
      expect(await records.bindFile(a.id, saved.id)).toBe(true);
      expect(await fileOf(admin, saved.id)).toMatchObject({
        id: saved.id,
        user_id: a.id,
        filename: row.filename,
        mime: 'image/jpeg',
        size: 128,
        storage_key: row.storageKey,
        purpose: AVATAR_FILE_PURPOSE,
        parse_status: 'done',
        file_deleted_at: null,
      });
      expect(await pointerOf(admin, a.id)).toEqual({
        avatar_file_id: saved.id,
        avatar_url: null,
      });
      expect(await records.findOwned(a.id, saved.id)).toEqual({
        id: saved.id,
        userId: a.id,
        storageKey: row.storageKey,
      });
      expect(await objectNames(admin, a.id)).toContain(row.filename);
    });
  }, 60_000);

  it('再次绑定后 profile 指向新行，新行未删除', async () => {
    await withAvatarUsers(db, async ({ admin, a, paths }) => {
      const records = recordsOf(admin);
      const first = avatarFile(a.id, 'jpg', 64);
      const second = avatarFile(a.id, 'png', 96);
      paths.push(first.storageKey, second.storageKey);
      await putObject(admin, first.storageKey, 'jpg');
      await putObject(admin, second.storageKey, 'png');
      const oldId = (await records.insertFile(first)).id;
      expect(await records.bindFile(a.id, oldId)).toBe(true);
      const nextId = (await records.insertFile(second)).id;
      expect(await records.bindFile(a.id, nextId)).toBe(true);
      expect(await pointerOf(admin, a.id)).toEqual({
        avatar_file_id: nextId,
        avatar_url: null,
      });
      expect(await fileOf(admin, nextId)).toMatchObject({
        id: nextId,
        user_id: a.id,
        storage_key: second.storageKey,
        purpose: AVATAR_FILE_PURPOSE,
        mime: 'image/png',
        file_deleted_at: null,
      });
    });
  }, 60_000);

  // DEFECT: bindFile 只更新 profile.avatar_file_id。
  // 旧 upload_file.file_deleted_at 仍是 null，avatars 桶里的旧对象还在。不改 src。
  it.fails(
    'DEFECT: 替换头像后旧行未软删，旧对象仍在',
    async () => {
      await withAvatarUsers(db, async ({ admin, a, paths }) => {
        const records = recordsOf(admin);
        const first = avatarFile(a.id, 'jpg', 40);
        const second = avatarFile(a.id, 'png', 48);
        paths.push(first.storageKey, second.storageKey);
        await putObject(admin, first.storageKey, 'jpg');
        await putObject(admin, second.storageKey, 'png');
        const oldId = (await records.insertFile(first)).id;
        expect(await records.bindFile(a.id, oldId)).toBe(true);
        const nextId = (await records.insertFile(second)).id;
        expect(await records.bindFile(a.id, nextId)).toBe(true);
        const old = await fileOf(admin, oldId);
        expect(old.file_deleted_at).toEqual(expect.any(String));
        expect(old.user_id).toBe(a.id);
        expect(await pointerOf(admin, a.id)).toMatchObject({ avatar_file_id: nextId });
        const names = await objectNames(admin, a.id);
        expect(names).not.toContain(first.filename);
        expect(names).toContain(second.filename);
      });
    },
    60_000,
  );

  it('他人不能读写对方的头像行和对象', async () => {
    await withAvatarUsers(db, async ({ admin, a, b, paths }) => {
      const row = avatarFile(a.id, 'png', 32);
      paths.push(row.storageKey);
      await putObject(admin, row.storageKey, 'png');
      const records = recordsOf(admin);
      const saved = await records.insertFile(row);
      expect(await records.bindFile(a.id, saved.id)).toBe(true);

      const read = await b.client.from('upload_file').select('id,storage_key').eq('id', saved.id);
      const updated = await b.client
        .from('upload_file')
        .update({ filename: 'stolen.png' })
        .eq('id', saved.id)
        .select('id');
      const removed = await b.client.from('upload_file').delete().eq('id', saved.id).select('id');
      const inserted = await b.client
        .from('upload_file')
        .insert({
          user_id: a.id,
          filename: 'x.png',
          mime: 'image/png',
          size: 8,
          storage_key: `${a.id}/${crypto.randomUUID()}.png`,
          purpose: 'avatar',
          parse_status: 'done',
        })
        .select('id');
      expect(read.error ?? updated.error ?? removed.error).toBeNull();
      expect([read.data, updated.data, removed.data]).toEqual([[], [], []]);
      expect(inserted.error?.code).toBe('42501');

      const peek = await b.client.from('profile').select('avatar_file_id').eq('id', a.id);
      const patch = await b.client
        .from('profile')
        .update({ avatar_file_id: null })
        .eq('id', a.id)
        .select('id');
      expect(peek.error ?? patch.error).toBeNull();
      expect([peek.data, patch.data]).toEqual([[], []]);
      expect(await records.findOwned(b.id, saved.id)).toBeNull();

      const ownName = `${crypto.randomUUID()}.png`;
      const ownInsert = await b.client
        .from('upload_file')
        .insert({
          user_id: b.id,
          filename: ownName,
          mime: 'image/png',
          size: 8,
          storage_key: `${b.id}/${ownName}`,
          purpose: 'avatar',
          parse_status: 'done',
        })
        .select('id')
        .single();
      expect(ownInsert.error).toBeNull();
      const hidden = await a.client
        .from('upload_file')
        .select('id')
        .eq('id', ownInsert.data?.id ?? '');
      expect(hidden.error).toBeNull();
      expect(hidden.data).toEqual([]);

      const own = await a.client
        .from('upload_file')
        .select('id,purpose')
        .eq('id', saved.id)
        .single();
      expect(own.error).toBeNull();
      expect(own.data).toEqual({ id: saved.id, purpose: 'avatar' });
      expect(await fileOf(admin, saved.id)).toMatchObject({
        filename: row.filename,
        file_deleted_at: null,
        storage_key: row.storageKey,
      });
      expect(await pointerOf(admin, a.id)).toEqual({
        avatar_file_id: saved.id,
        avatar_url: null,
      });

      const intruder = `${crypto.randomUUID()}.jpg`;
      const deniedUpload = await b.client.storage
        .from('avatars')
        .upload(`${a.id}/${intruder}`, JPEG, {
          contentType: 'image/jpeg',
          upsert: false,
        });
      expect(deniedUpload.error).toBeTruthy();
      await b.client.storage.from('avatars').remove([row.storageKey]);
      const foreignList = await b.client.storage.from('avatars').list(a.id, { limit: 100 });
      const foreignNames = foreignList.error
        ? []
        : (foreignList.data ?? []).map((item) => item.name);
      expect(foreignNames).not.toContain(row.filename);
      expect(await objectNames(admin, a.id)).toEqual([row.filename]);
      const download = await b.client.storage.from('avatars').download(row.storageKey);
      expect(download.data).toBeNull();
    });
  }, 60_000);

  it('超过 2MB 或非 jpeg/png 以 INTERNAL_ERROR 拒绝，不落行', async () => {
    await withAvatarUsers(db, async ({ admin, a }) => {
      const records = recordsOf(admin);
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const tooBig = avatarFile(a.id, 'jpg', AVATAR_MAX_BYTES + 1);
      const gif = avatarFile(a.id, 'jpg', 32);
      const webp = avatarFile(a.id, 'png', 32);
      const rejected = async (row: NewAvatarFile) => {
        const err = await records.insertFile(row).then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(err).toBeInstanceOf(HttpError);
        expect(err).toMatchObject({ code: 'INTERNAL_ERROR', status: 500 });
      };
      try {
        await rejected(tooBig);
        await rejected({ ...gif, mime: 'image/gif' as 'image/jpeg' });
        await rejected({ ...webp, mime: 'image/webp' as 'image/png' });
      } finally {
        spy.mockRestore();
      }

      const edge = avatarFile(a.id, 'png', AVATAR_MAX_BYTES);
      const saved = await records.insertFile(edge);
      expect(await fileOf(admin, saved.id)).toMatchObject({
        size: AVATAR_MAX_BYTES,
        mime: 'image/png',
        purpose: AVATAR_FILE_PURPOSE,
        file_deleted_at: null,
      });
      const left = await admin.from('upload_file').select('storage_key').eq('user_id', a.id);
      expect(left.error).toBeNull();
      expect(left.data).toEqual([{ storage_key: edge.storageKey }]);

      // 列检查仍是 10MB 与 mime 白名单。绕过 files.ts 时得到 23514，insertFile 的调用方看不到这个码。
      const rawType = await admin
        .from('upload_file')
        .insert({
          user_id: a.id,
          filename: 'a.webp',
          mime: 'image/webp',
          size: 10,
          storage_key: `${a.id}/${crypto.randomUUID()}.webp`,
          purpose: 'avatar',
          parse_status: 'done',
        })
        .select('id');
      expect(rawType.error?.code).toBe('23514');
      const rawSize = await admin
        .from('upload_file')
        .insert({
          user_id: a.id,
          filename: 'big.jpg',
          mime: 'image/jpeg',
          size: 10 * 1024 * 1024 + 1,
          storage_key: `${a.id}/${crypto.randomUUID()}.jpg`,
          purpose: 'avatar',
          parse_status: 'done',
        })
        .select('id');
      expect(rawSize.error?.code).toBe('23514');
      const after = await admin.from('upload_file').select('id').eq('user_id', a.id);
      expect(after.data).toHaveLength(1);
    });
  }, 60_000);
});
