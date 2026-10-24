import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/server/http/respond';
import {
  bindAvatar,
  setAvatarRecords,
  setAvatarStorage,
  signAvatarUrl,
} from '@/server/profile/avatar';
import type { AvatarFileRow, AvatarRecords, AvatarStorage } from '@/server/profile/port';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const FILE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PATH = `${USER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;

afterEach(() => {
  setAvatarRecords(null);
  setAvatarStorage(null);
  vi.restoreAllMocks();
});

function file(over: Partial<AvatarFileRow> = {}): AvatarFileRow {
  return { id: FILE, userId: USER, storageKey: PATH, ...over };
}

function setup(opts?: {
  row?: AvatarFileRow | null;
  present?: 'present' | 'absent';
  bound?: boolean;
  probeError?: boolean;
  signed?: string | null;
  signError?: boolean;
}) {
  const bound: { userId: string; fileId: string }[] = [];
  const probes: string[] = [];
  const signs: string[] = [];
  let lookups = 0;
  const row: AvatarFileRow | null = opts && 'row' in opts ? (opts.row ?? null) : file();
  const records: AvatarRecords = {
    async insertFile() {
      throw new Error('no insert');
    },
    async findOwned(userId, fileId) {
      lookups += 1;
      if (!row || row.id !== fileId || row.userId !== userId) return null;
      return row;
    },
    async findById(fileId) {
      lookups += 1;
      if (!row || row.id !== fileId) return null;
      return row;
    },
    async bindFile(userId, fileId) {
      if (opts?.bound === false) return false;
      bound.push({ userId, fileId });
      return true;
    },
  };
  const storage: AvatarStorage = {
    async save() {
      throw new Error('no save');
    },
    async remove() {},
    async sign(path) {
      signs.push(path);
      if (opts?.signError) throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
      return opts?.signed === undefined
        ? `https://storage.example/sign/${path}?token=sig`
        : opts.signed;
    },
    async probe(path) {
      probes.push(path);
      if (opts?.probeError) throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
      return opts?.present ?? 'present';
    },
  };
  setAvatarRecords(records);
  setAvatarStorage(storage);
  return {
    bound,
    probes,
    signs,
    lookups: () => lookups,
  };
}

function storageWith(sign: AvatarStorage['sign']): AvatarStorage {
  return {
    async save() {
      throw new Error('no save');
    },
    async remove() {},
    sign,
    async probe() {
      return 'present';
    },
  };
}

describe('bindAvatar', () => {
  it('本人且对象在 avatars 桶时只绑定 file id', async () => {
    const ctx = setup();
    await expect(bindAvatar(USER, FILE)).resolves.toBeUndefined();
    expect(ctx.probes).toEqual([PATH]);
    expect(ctx.bound).toEqual([{ userId: USER, fileId: FILE }]);
  });

  it('文件不存在或不属于当前用户时 404，不探测桶', async () => {
    const missing = setup({ row: null });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(missing.probes).toEqual([]);
    expect(missing.bound).toEqual([]);

    const foreign = setup({ row: file({ userId: OTHER }) });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(foreign.probes).toEqual([]);
    expect(foreign.bound).toEqual([]);
  });

  it('file id 不是 uuid 时 400，不读库', async () => {
    const ctx = setup();
    await expect(bindAvatar(USER, 'not-a-uuid')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
      details: { field: 'avatar_file_id', reason: 'must_be_uuid' },
    });
    expect(ctx.lookups()).toBe(0);
  });

  it('路径不是头像对象，或桶里没有该对象时 400', async () => {
    const badKey = setup({ row: file({ storageKey: `${USER}/notes/a.pdf` }) });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
      details: { field: 'avatar_file_id', reason: 'not_avatar' },
    });
    expect(badKey.probes).toEqual([]);
    expect(badKey.bound).toEqual([]);

    const absent = setup({ present: 'absent' });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'avatar_file_id', reason: 'not_avatar' },
    });
    expect(absent.bound).toEqual([]);
  });

  it('桶探测失败为 500，profile 不存在为 404', async () => {
    const down = setup({ probeError: true });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 500,
    });
    expect(down.bound).toEqual([]);

    const gone = setup({ bound: false });
    await expect(bindAvatar(USER, FILE)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(gone.probes).toEqual([PATH]);
    expect(gone.bound).toEqual([]);
  });

  it('user id 非法时 500，日志不含该值', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = setup();
    await expect(bindAvatar('../token=secret', FILE)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(ctx.lookups()).toBe(0);
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_bind');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('../');
  });
});

describe('signAvatarUrl', () => {
  it('未设头像返回 null，不读库也不签 URL', async () => {
    const ctx = setup();
    const refs: { avatar_file_id?: string | null; avatar_url?: string }[] = [
      {},
      { avatar_file_id: null },
      { avatar_file_id: '' },
      { avatar_url: 'https://evil.example/a?token=x' },
    ];
    expect(await signAvatarUrl(null)).toBeNull();
    expect(await signAvatarUrl(undefined)).toBeNull();
    expect(await signAvatarUrl('')).toBeNull();
    expect(await signAvatarUrl('not-a-uuid')).toBeNull();
    for (const ref of refs) expect(await signAvatarUrl(ref)).toBeNull();
    expect(ctx.lookups()).toBe(0);
    expect(ctx.signs).toEqual([]);
  });

  it('按 file id 或 profile.avatar_file_id 签 600 秒 URL', async () => {
    const ctx = setup();
    const url = `https://storage.example/sign/${PATH}?token=sig`;
    expect(await signAvatarUrl(FILE)).toBe(url);
    expect(await signAvatarUrl({ id: USER, avatar_file_id: FILE })).toBe(url);
    expect(ctx.signs).toEqual([PATH, PATH]);
  });

  it('文件不存在、用户不一致、路径不对或对象已删时返回 null', async () => {
    const missing = setup({ row: null });
    expect(await signAvatarUrl(FILE)).toBeNull();
    expect(missing.signs).toEqual([]);

    const mismatch = setup();
    expect(await signAvatarUrl({ id: OTHER, avatar_file_id: FILE })).toBeNull();
    expect(mismatch.signs).toEqual([]);

    const badPath = setup({ row: file({ storageKey: 'uploads/plain.pdf' }) });
    expect(await signAvatarUrl(FILE)).toBeNull();
    expect(badPath.signs).toEqual([]);

    const gone = setup({ signed: null });
    expect(await signAvatarUrl({ avatar_file_id: FILE })).toBeNull();
    expect(gone.signs).toEqual([PATH]);
  });

  it('签名传输失败返回 null，不向外抛', async () => {
    setup({ signError: true });
    expect(await signAvatarUrl(FILE)).toBeNull();
  });

  it('sign 同步抛错时返回 null', async () => {
    const ctx = setup();
    let called = 0;
    setAvatarStorage(
      storageWith(() => {
        called += 1;
        throw new Error('sync sign failed');
      }),
    );
    expect(await signAvatarUrl(FILE)).toBeNull();
    expect(called).toBe(1);
    expect(ctx.lookups()).toBe(1);
  });

  it('sign 返回 rejected Promise 时返回 null', async () => {
    setup();
    let called = 0;
    setAvatarStorage(
      storageWith(() => {
        called += 1;
        return Promise.reject(new Error('sign rejected'));
      }),
    );
    expect(await signAvatarUrl(FILE)).toBeNull();
    expect(called).toBe(1);
  });

  it('findById 抛错仍然向外抛', async () => {
    const ctx = setup();
    const err = new Error('findById failed');
    setAvatarRecords({
      async insertFile() {
        throw new Error('no insert');
      },
      async findOwned() {
        return null;
      },
      async findById() {
        throw err;
      },
      async bindFile() {
        return false;
      },
    });
    await expect(signAvatarUrl(FILE)).rejects.toBe(err);
    expect(ctx.signs).toEqual([]);
  });
});
