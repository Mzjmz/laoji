import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/server/http/respond';
import { AVATAR_BUCKET, AVATAR_SIGNED_URL_SEC, type AvatarObject } from '@/server/profile/port';
import { createSupabaseAvatarStorage, type AvatarStorageClient } from '@/server/profile/storage';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface Call {
  bucket: string;
  op: 'upload' | 'sign' | 'remove' | 'list';
  path: string;
  bytes?: Uint8Array;
  contentType?: string;
  upsert?: boolean;
  expiresIn?: number;
  search?: string;
}

function jpeg(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  return bytes;
}

function fake(opts?: {
  uploadError?: string;
  signError?: string;
  signedUrl?: string;
  removeError?: string;
  list?: { name: string }[];
  listError?: string;
  throwOn?: 'upload' | 'sign' | 'remove';
}): { client: AvatarStorageClient; calls: Call[] } {
  const calls: Call[] = [];
  const client: AvatarStorageClient = {
    storage: {
      from(bucket) {
        return {
          async upload(path, body, options) {
            calls.push({
              bucket,
              op: 'upload',
              path,
              bytes: body,
              contentType: options?.contentType,
              upsert: options?.upsert,
            });
            if (opts?.throwOn === 'upload') throw new Error('https://leak.example/upload?token=up');
            if (opts?.uploadError) return { error: { message: opts.uploadError } };
            return { error: null };
          },
          async createSignedUrl(path, expiresIn) {
            calls.push({ bucket, op: 'sign', path, expiresIn });
            if (opts?.throwOn === 'sign') throw new Error('https://leak.example/sign?token=sig');
            if (opts?.signError) return { data: null, error: { message: opts.signError } };
            const signedUrl =
              opts?.signedUrl ?? `https://storage.example/sign/${bucket}/${path}?token=t`;
            return { data: { signedUrl }, error: null };
          },
          async remove(paths) {
            for (const path of paths) calls.push({ bucket, op: 'remove', path });
            if (opts?.throwOn === 'remove') throw new Error('https://leak.example/remove?token=rm');
            if (opts?.removeError) return { error: { message: opts.removeError } };
            return { error: null };
          },
          async list(prefix, options) {
            calls.push({ bucket, op: 'list', path: prefix, search: options?.search });
            if (opts?.listError) return { data: null, error: { message: opts.listError } };
            return { data: opts?.list ?? [], error: null };
          },
        };
      },
    },
  };
  return { client, calls };
}

function object(over: Partial<AvatarObject> = {}): AvatarObject {
  return {
    userId: USER_A,
    bytes: jpeg(),
    contentType: 'image/jpeg',
    ext: 'jpg',
    ...over,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('supabase avatar storage', () => {
  it('写入私有桶 avatars，路径按 user_id 隔离，返回签名 URL', async () => {
    const a = fake();
    const storage = createSupabaseAvatarStorage(a.client);
    const saved = await storage.save(object());
    expect(a.calls.map((c) => c.op)).toEqual(['upload', 'sign']);
    expect(a.calls[0]?.bucket).toBe(AVATAR_BUCKET);
    expect(a.calls[0]?.contentType).toBe('image/jpeg');
    expect(a.calls[0]?.upsert).toBe(false);
    expect(a.calls[0]?.bytes).toEqual(jpeg());
    expect(a.calls[0]?.path).toMatch(new RegExp(`^${USER_A}/[0-9a-f-]{36}\\.jpg$`, 'i'));
    expect(a.calls[1]?.path).toBe(a.calls[0]?.path);
    expect(a.calls[1]?.expiresIn).toBe(AVATAR_SIGNED_URL_SEC);
    expect(saved.path).toBe(a.calls[0]?.path);
    expect(saved.avatarUrl).toBe(`https://storage.example/sign/avatars/${saved.path}?token=t`);

    const b = fake();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const other = await createSupabaseAvatarStorage(b.client).save(
      object({ userId: USER_B, bytes: png, contentType: 'image/png', ext: 'png' }),
    );
    expect(other.path.startsWith(`${USER_B}/`)).toBe(true);
    expect(other.path.endsWith('.png')).toBe(true);
    expect(other.path).not.toBe(saved.path);
  });

  it('接受本地 http 签名 URL', async () => {
    const url = 'http://127.0.0.1:54321/storage/v1/object/sign/avatars/x?token=t';
    const { client } = fake({ signedUrl: url });
    const saved = await createSupabaseAvatarStorage(client).save(object());
    expect(saved.avatarUrl).toBe(url);
  });

  it('user_id 不是 uuid、类型不一致、上传或签名失败时 500，且日志不含签名 URL', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const badId = fake();
    await expect(
      createSupabaseAvatarStorage(badId.client).save(object({ userId: '../etc' })),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', status: 500 });
    expect(badId.calls).toEqual([]);

    const mismatch = fake();
    const lied = object({ contentType: 'image/png', ext: 'jpg' }) as AvatarObject;
    await expect(createSupabaseAvatarStorage(mismatch.client).save(lied)).rejects.toBeInstanceOf(
      HttpError,
    );
    expect(mismatch.calls).toEqual([]);

    for (const opts of [
      { uploadError: 'https://leak.example/token=upload' },
      { signError: 'https://leak.example/token=sign' },
      { signedUrl: 'javascript:alert(1)' },
      { signedUrl: 'not a url' },
      { throwOn: 'upload' as const },
      { throwOn: 'sign' as const },
    ]) {
      const { client, calls } = fake(opts);
      await expect(createSupabaseAvatarStorage(client).save(object())).rejects.toMatchObject({
        code: 'INTERNAL_ERROR',
      });
      const uploadFailed = Boolean(opts.uploadError || opts.throwOn === 'upload');
      expect(calls.some((c) => c.op === 'sign')).toBe(!uploadFailed);
      const shouldRemove = opts.throwOn === 'upload' || !uploadFailed;
      expect(calls.some((c) => c.op === 'remove')).toBe(shouldRemove);
    }

    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_upload');
    expect(logged).toContain('avatar_sign');
    expect(logged).not.toContain('leak.example');
    expect(logged).not.toContain('token=');
    expect(logged).not.toContain('javascript:');
  });

  it('签名失败后清理对象；清理失败的日志不含驱动原文', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const leaked = fake({
      signError: 'Object not found',
      removeError: 'https://leak.example/rm?token=rm',
    });
    await expect(createSupabaseAvatarStorage(leaked.client).save(object())).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(leaked.calls.map((c) => c.op)).toEqual(['upload', 'sign', 'remove']);
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_cleanup');
    expect(logged).toContain('avatar_sign');
    expect(logged).not.toContain('leak.example');
    expect(logged).not.toContain('token');
  });

  it('sign 与 probe 只访问 avatars 桶，非法路径不发请求', async () => {
    const name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
    const path = `${USER_A}/${name}`;
    const listed = fake({
      list: [{ name: `${name}.bak` }, { name }],
    });
    const storage = createSupabaseAvatarStorage(listed.client);
    await expect(storage.probe(path)).resolves.toBe('present');
    expect(listed.calls[0]).toMatchObject({
      bucket: AVATAR_BUCKET,
      op: 'list',
      path: USER_A,
      search: name,
    });
    const other = `${USER_A}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
    await expect(storage.probe(other)).resolves.toBe('absent');
    await expect(storage.probe(`${USER_A}/notes/a.pdf`)).resolves.toBe('absent');
    await expect(storage.probe('../etc/passwd')).resolves.toBe('absent');
    expect(listed.calls.filter((c) => c.op === 'list')).toHaveLength(2);

    const signed = fake();
    const url = await createSupabaseAvatarStorage(signed.client).sign(path);
    expect(url).toBe(`https://storage.example/sign/avatars/${path}?token=t`);
    expect(signed.calls[0]).toMatchObject({
      op: 'sign',
      path,
      expiresIn: AVATAR_SIGNED_URL_SEC,
      bucket: AVATAR_BUCKET,
    });
    await expect(
      createSupabaseAvatarStorage(signed.client).sign('javascript:alert(1)'),
    ).resolves.toBeNull();
    expect(signed.calls).toHaveLength(1);
  });

  it('对象不存在时 sign 返回 null；桶不存在仍是 500', async () => {
    const path = `${USER_A}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;
    const missing = fake({ signError: 'Object not found' });
    await expect(createSupabaseAvatarStorage(missing.client).sign(path)).resolves.toBeNull();

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bucket = fake({ signError: 'Bucket not found' });
    await expect(createSupabaseAvatarStorage(bucket.client).sign(path)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    const listed = fake({ listError: 'Bucket not found' });
    await expect(createSupabaseAvatarStorage(listed.client).probe(path)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).not.toContain('Bucket');
  });

  it('remove 拒绝越权路径，失败日志不含原文', async () => {
    const path = `${USER_A}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
    const ok = fake();
    await createSupabaseAvatarStorage(ok.client).remove(path);
    expect(ok.calls).toEqual([{ bucket: AVATAR_BUCKET, op: 'remove', path }]);

    const blocked = fake();
    await expect(
      createSupabaseAvatarStorage(blocked.client).remove('../etc'),
    ).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(blocked.calls).toEqual([]);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = fake({ removeError: 'https://leak.example/rm?token=rm' });
    await expect(createSupabaseAvatarStorage(failed.client).remove(path)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_remove');
    expect(logged).not.toContain('leak.example');
    expect(logged).not.toContain('token');
  });
});
