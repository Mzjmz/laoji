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
const PATH = `${USER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;

interface Call {
  table: string;
  action: 'insert' | 'update' | 'select';
  values?: Record<string, unknown>;
  columns?: string;
  filters: { column: string; value: string }[];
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
      columns: 'id,user_id,storage_key',
      filters: [
        { column: 'id', value: FILE },
        { column: 'user_id', value: USER },
      ],
    });
    expect(await records.findById(FILE)).toMatchObject({ userId: USER });
    expect(calls[1]?.filters).toEqual([{ column: 'id', value: FILE }]);
    expect(await records.findOwned('nope', FILE)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('绑定只更新 profile.avatar_file_id，没有行则 false', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const replies: Reply[] = [
      { data: { id: USER }, error: null },
      { data: null, error: null },
      { data: null, error: { message: 'column avatar_file_id does not exist token=col' } },
    ];
    const { db, calls } = fake(() => replies.shift() ?? { data: null, error: null });
    const records = createSupabaseAvatarRecords(db);
    expect(await records.bindFile(USER, FILE)).toBe(true);
    expect(calls[0]).toMatchObject({
      table: 'profile',
      action: 'update',
      columns: 'id',
      filters: [{ column: 'id', value: USER }],
    });
    expect(calls[0]?.values).toEqual({ avatar_file_id: FILE });
    expect(calls[0]?.values).not.toHaveProperty('avatar_url');
    expect(await records.bindFile(USER, FILE)).toBe(false);
    await expect(records.bindFile(USER, FILE)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('avatar_bind');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('avatar_file_id');
  });
});
