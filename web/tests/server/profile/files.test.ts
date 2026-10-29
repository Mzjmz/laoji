import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/server/http/respond';
import {
  createSupabaseAvatarRecords,
  type AvatarDb,
  type AvatarQuery,
} from '@/server/profile/files';
import { AVATAR_FILE_PURPOSE, type NewAvatarFile } from '@/server/profile/port';

const USER = '11111111-1111-4111-8111-111111111111';
const FILE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OLD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PATH = `${USER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const OLD_PATH = `${USER}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg`;

interface Call {
  table: string;
  action: 'insert' | 'update' | 'select';
  values?: Record<string, unknown>;
  columns?: string;
  filters: { column: string; value: string | null }[];
  mode: 'maybe' | 'single';
}

type Reply = { data: Record<string, unknown> | null; error: { message: string } | null };

function fake(reply: (call: Call) => Reply): { db: AvatarDb; calls: Call[] } {
  const calls: Call[] = [];
  const db: AvatarDb = {
    from(table) {
      const call: Call = { table, action: 'select', filters: [], mode: 'maybe' };
      const query: AvatarQuery = {
        insert(values) {
          call.action = 'insert';
          call.values = values;
          return query;
        },
        update(values) {
          call.action = 'update';
          call.values = values;
          return query;
        },
        select(columns) {
          call.columns = columns;
          return query;
        },
        eq(column, value) {
          call.filters.push({ column, value });
          return query;
        },
        is(column, value) {
          call.filters.push({ column, value });
          return query;
        },
        maybeSingle() {
          call.mode = 'maybe';
          calls.push(call);
          return Promise.resolve(reply(call));
        },
        single() {
          call.mode = 'single';
          calls.push(call);
          return Promise.resolve(reply(call));
        },
      };
      return query;
    },
  };
  return { db, calls };
}

function row(): NewAvatarFile {
  return {
    userId: USER,
    filename: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg',
    mime: 'image/jpeg',
    size: 32,
    storageKey: PATH,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('upload_file 记录', () => {
  it('插入带 user_id、真实 mime 和 purpose=avatar，不写 avatar_url', async () => {
    const { db, calls } = fake(() => ({ data: { id: FILE }, error: null }));
    const saved = await createSupabaseAvatarRecords(db).insertFile(row());
    expect(saved).toEqual({ id: FILE });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      table: 'upload_file',
      action: 'insert',
      columns: 'id',
      mode: 'single',
    });
    expect(calls[0]?.values).toEqual({
      user_id: USER,
      filename: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg',
      mime: 'image/jpeg',
      size: 32,
      storage_key: PATH,
      purpose: AVATAR_FILE_PURPOSE,
      parse_status: 'done',
    });
    expect(calls[0]?.values).not.toHaveProperty('avatar_url');
    expect(calls[0]?.values).not.toHaveProperty('extracted_text');
  });

  it('检查约束失败时 500，日志不含数据库原文', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const message =
      'violates check constraint upload_file_mime_check https://leak.example?token=db';
    const { db, calls } = fake(() => ({ data: null, error: { message } }));
    await expect(createSupabaseAvatarRecords(db).insertFile(row())).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 500,
    });
    expect(calls).toHaveLength(1);
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_record');
    expect(logged).not.toContain('leak.example');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('image/jpeg');
  });

  it('user id、路径或 mime 不合法时不插入', async () => {
    const { db, calls } = fake(() => ({ data: { id: FILE }, error: null }));
    const records = createSupabaseAvatarRecords(db);
    const bad: NewAvatarFile[] = [
      { ...row(), userId: 'not-uuid' },
      { ...row(), userId: '../etc' },
      { ...row(), storageKey: `${USER}/notes/a.pdf`, filename: 'a.pdf' },
      { ...row(), filename: 'other.jpg' },
      { ...row(), mime: 'image/gif' as 'image/jpeg' },
      { ...row(), size: -1 },
    ];
    for (const item of bad) {
      await expect(records.insertFile(item)).rejects.toBeInstanceOf(HttpError);
    }
    expect(calls).toEqual([]);
  });

  it('按 id 与 user_id 读取，不取出正文列', async () => {
    const { db, calls } = fake(() => ({
      data: { id: FILE, user_id: USER, storage_key: PATH },
      error: null,
    }));
    const records = createSupabaseAvatarRecords(db);
    expect(await records.findOwned(USER, FILE)).toEqual({
      id: FILE,
      userId: USER,
      storageKey: PATH,
    });
    expect(calls[0]).toMatchObject({
      table: 'upload_file',
      action: 'select',
      columns: 'id,user_id,storage_key,file_deleted_at',
      filters: [
        { column: 'id', value: FILE },
        { column: 'user_id', value: USER },
        { column: 'file_deleted_at', value: null },
      ],
    });
    expect(await records.findById(FILE)).toMatchObject({ userId: USER });
    expect(calls[1]?.filters).toEqual([
      { column: 'id', value: FILE },
      { column: 'file_deleted_at', value: null },
    ]);
    expect(await records.findOwned('nope', FILE)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('绑定只更新 profile.avatar_file_id，没有行则 false', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const replies: Reply[] = [
      { data: { avatar_file_id: null }, error: null },
      { data: { id: USER }, error: null },
      { data: null, error: null },
      { data: null, error: null },
      { data: null, error: { message: 'column avatar_file_id does not exist token=col' } },
    ];
    const { db, calls } = fake(() => replies.shift() ?? { data: null, error: null });
    const records = createSupabaseAvatarRecords(db);
    expect(await records.bindFile(USER, FILE)).toBe(true);
    expect(calls[0]).toMatchObject({
      table: 'profile',
      action: 'select',
      columns: 'avatar_file_id',
      filters: [{ column: 'id', value: USER }],
    });
    expect(calls[1]).toMatchObject({
      table: 'profile',
      action: 'update',
      columns: 'id',
      filters: [{ column: 'id', value: USER }],
    });
    expect(calls[1]?.values).toEqual({ avatar_file_id: FILE });
    expect(calls[1]?.values).not.toHaveProperty('avatar_url');
    expect(calls).toHaveLength(2);
    expect(await records.bindFile(USER, FILE)).toBe(false);
    expect(calls).toHaveLength(4);
    await expect(records.bindFile(USER, FILE)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_bind');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('avatar_file_id');
  });

  it('F15 头像替换：bindFile 软删不同的旧行并删除对象，同 id 不软删', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const removed: string[] = [];
    const replies: Reply[] = [
      { data: { avatar_file_id: OLD }, error: null },
      {
        data: { id: OLD, user_id: USER, storage_key: OLD_PATH, file_deleted_at: null },
        error: null,
      },
      { data: { id: USER }, error: null },
      { data: { id: OLD }, error: null },
      { data: { avatar_file_id: FILE }, error: null },
      { data: { id: USER }, error: null },
      { data: { avatar_file_id: OLD }, error: null },
      {
        data: { id: OLD, user_id: USER, storage_key: OLD_PATH, file_deleted_at: null },
        error: null,
      },
      { data: { id: USER }, error: null },
      { data: { id: OLD }, error: null },
    ];
    const { db, calls } = fake(() => replies.shift() ?? { data: null, error: null });
    (
      db as AvatarDb & {
        storage: {
          from(bucket: string): {
            remove(paths: string[]): Promise<{ error: { message?: string } | null }>;
          };
        };
      }
    ).storage = {
      from(bucket) {
        expect(bucket).toBe('avatars');
        return {
          remove(paths) {
            removed.push(...paths);
            if (removed.length > 1) {
              return Promise.reject(new Error(`https://leak.example/x token=secret ${OLD_PATH}`));
            }
            return Promise.resolve({ error: null });
          },
        };
      },
    };
    const records = createSupabaseAvatarRecords(db);
    expect(await records.bindFile(USER, FILE)).toBe(true);
    const stamp = calls[3]?.values?.file_deleted_at;
    expect(typeof stamp).toBe('string');
    expect(Math.abs(Date.now() - Date.parse(String(stamp)))).toBeLessThan(5000);
    expect(calls[3]).toMatchObject({
      table: 'upload_file',
      action: 'update',
      filters: [
        { column: 'id', value: OLD },
        { column: 'user_id', value: USER },
        { column: 'file_deleted_at', value: null },
      ],
    });
    expect(removed).toEqual([OLD_PATH]);
    const beforeSame = calls.length;
    expect(await records.bindFile(USER, FILE)).toBe(true);
    expect(calls).toHaveLength(beforeSame + 2);
    expect(calls.slice(beforeSame).every((call) => call.table === 'profile')).toBe(true);
    expect(await records.bindFile(USER, FILE)).toBe(true);
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_cleanup');
    expect(logged).not.toContain('leak.example');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain(OLD_PATH);
    expect(removed).toEqual([OLD_PATH, OLD_PATH]);
  });

  it('F15 头像替换：绑定前读出 avatar_file_id，没有则 null', async () => {
    const replies: Reply[] = [
      { data: { avatar_file_id: FILE }, error: null },
      { data: { avatar_file_id: null }, error: null },
      { data: null, error: null },
    ];
    const { db, calls } = fake(() => replies.shift() ?? { data: null, error: null });
    const records = createSupabaseAvatarRecords(db);
    expect(await records.boundFileId(USER)).toBe(FILE);
    expect(calls[0]).toMatchObject({
      table: 'profile',
      action: 'select',
      columns: 'avatar_file_id',
      filters: [{ column: 'id', value: USER }],
    });
    expect(await records.boundFileId(USER)).toBeNull();
    expect(await records.boundFileId(USER)).toBeNull();
    expect(await records.boundFileId('nope')).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('F15 头像替换：findById 与 findOwned 忽略 file_deleted_at 非空的行', async () => {
    const { db, calls } = fake(() => ({
      data: {
        id: FILE,
        user_id: USER,
        storage_key: PATH,
        file_deleted_at: '2026-10-28T00:00:00.000Z',
      },
      error: null,
    }));
    const records = createSupabaseAvatarRecords(db);
    expect(await records.findById(FILE)).toBeNull();
    expect(await records.findOwned(USER, FILE)).toBeNull();
    expect(calls[0]?.filters).toContainEqual({ column: 'file_deleted_at', value: null });
    expect(calls[1]?.filters).toContainEqual({ column: 'file_deleted_at', value: null });
  });

  it('F15 头像替换：retireFile 只给本人未删行写 file_deleted_at', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const replies: Reply[] = [
      { data: { id: FILE }, error: null },
      { data: null, error: null },
      { data: null, error: { message: 'column file_deleted_at token=del' } },
    ];
    const { db, calls } = fake(() => replies.shift() ?? { data: null, error: null });
    const records = createSupabaseAvatarRecords(db);
    expect(await records.retireFile(USER, FILE)).toBe(true);
    expect(calls[0]).toMatchObject({
      table: 'upload_file',
      action: 'update',
      columns: 'id',
      filters: [
        { column: 'id', value: FILE },
        { column: 'user_id', value: USER },
        { column: 'file_deleted_at', value: null },
      ],
    });
    const stamp = calls[0]?.values?.file_deleted_at;
    expect(typeof stamp).toBe('string');
    expect(Math.abs(Date.now() - Date.parse(String(stamp)))).toBeLessThan(5000);
    expect(calls[0]?.values).not.toHaveProperty('avatar_url');
    expect(await records.retireFile(USER, FILE)).toBe(false);
    await expect(records.retireFile(USER, FILE)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_retire');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('file_deleted_at');
    expect(await records.retireFile('nope', FILE)).toBe(false);
    expect(await records.retireFile(USER, 'nope')).toBe(false);
    expect(calls).toHaveLength(3);
  });
});
