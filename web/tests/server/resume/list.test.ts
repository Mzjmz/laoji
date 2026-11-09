import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/v1/files/route';
import { mockPrep } from '@/mocks/fe-a-prep';
import { HttpError } from '@/server/http/respond';
import { listSharedResumes, type ResumeListDb } from '@/server/resume/list';

type Row = Record<string, unknown>;
type Page = { data: Row[] | null; error: { message: string } | null };

const state = {
  rows: [] as Row[],
  tables: [] as string[],
  selected: [] as string[],
  eqs: [] as string[],
  isNull: [] as string[],
  orders: [] as string[],
  errorMessage: null as string | null,
};

const bridge = vi.hoisted(() => ({ client: null as (() => unknown) | null }));

vi.mock('@/server/kb/context', async () => {
  const { HttpError } = await import('@/server/http/respond');
  return {
    getDeps: () => ({}),
    registerDepsFactory() {},
    async requireUser(req: Request) {
      const matched = /^Bearer\s+t-(.+)$/i.exec(req.headers.get('authorization') ?? '');
      if (!matched?.[1]) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
      return { userId: matched[1], repo: {}, clock: { now: () => new Date() } };
    },
  };
});

vi.mock('@/server/db/supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/supabase')>();
  return {
    ...actual,
    getServiceClient: () => {
      if (!bridge.client) throw new Error('list db not ready');
      return bridge.client();
    },
  };
});

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function resume(n: number, over: Row = {}): Row {
  return {
    id: id(n),
    user_id: U1,
    purpose: 'resume',
    filename: `f${n}.pdf`,
    created_at: '2026-10-01T00:00:00.000Z',
    redact_status: 'ok',
    resume_deleted_at: null,
    file_deleted_at: '2026-10-01T00:00:01.000Z',
    resume_text_redacted: 'SECRET-13800138000',
    extracted_text: 'RAW-BODY',
    storage_key: 'user/secret-key',
    resume_snapshot: 'SNAPSHOT-BODY',
    ...over,
  };
}

function reset(): void {
  for (const key of ['rows', 'tables', 'selected', 'eqs', 'isNull', 'orders'] as const) {
    state[key] = [];
  }
  state.errorMessage = null;
}

function memoryDb() {
  return {
    from(table: string) {
      state.tables.push(table);
      const source = table === 'upload_file' ? state.rows : [];
      const filters: Array<(row: Row) => boolean> = [];
      let sort: { column: string; ascending: boolean } | null = null;
      const query = {
        select(columns: string) {
          state.selected.push(columns);
          return query;
        },
        eq(column: string, value: string) {
          state.eqs.push(`${column}=${value}`);
          filters.push((row) => row[column] === value);
          return query;
        },
        is(column: string, value: null) {
          state.isNull.push(column);
          filters.push((row) => row[column] === value);
          return query;
        },
        order(column: string, options: { ascending: boolean }) {
          state.orders.push(`${column}:${options.ascending}`);
          sort = { column, ascending: options.ascending };
          return query;
        },
        then(onFulfilled: (value: Page) => unknown, onRejected?: (reason: unknown) => unknown) {
          if (state.errorMessage) {
            return Promise.resolve({ data: null, error: { message: state.errorMessage } }).then(
              onFulfilled,
              onRejected,
            );
          }
          const column = sort?.column;
          const dir = sort?.ascending === false ? -1 : 1;
          const data = source.filter((row) => filters.every((fn) => fn(row)));
          if (column) {
            data.sort((a, b) => dir * String(a[column]).localeCompare(String(b[column])));
          }
          return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected);
        },
      };
      return query;
    },
  };
}

function seed(): void {
  state.rows = [
    resume(1, { filename: 'old.pdf' }),
    resume(2, { filename: 'new.pdf', created_at: '2026-10-20T00:00:00.000Z' }),
    resume(3, { filename: 'deleted.pdf', resume_deleted_at: '2026-10-02T00:00:00.000Z' }),
    resume(4, { redact_status: 'failed' }),
    resume(5, { redact_status: 'pending' }),
    resume(6, { redact_status: null }),
    resume(7, { purpose: 'jd' }),
    resume(8, { purpose: 'entry' }),
    resume(9, { user_id: U2, filename: 'other.pdf', created_at: '2026-10-28T00:00:00.000Z' }),
    resume(10, { filename: 'kept.pdf', created_at: '2026-10-25T00:00:00.000Z' }),
    resume(11, { purpose: 'avatar' }),
  ];
}

function get(purpose: string | null, user: string | null = U1) {
  const query = purpose === null ? '' : `?purpose=${encodeURIComponent(purpose)}`;
  const headers: Record<string, string> = user ? { authorization: `Bearer t-${user}` } : {};
  return GET(new Request(`http://localhost/api/v1/files${query}`, { headers }), {} as never);
}

beforeEach(() => {
  reset();
  bridge.client = () => memoryDb();
});

describe('GET /files?purpose=resume', () => {
  it('AC-09-48 跨用户、已删、失败或 pending 不出现，关闭上传仍返回，响应没有正文', async () => {
    seed();
    const res = await get('resume');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(body).toEqual({
      items: [
        { id: id(10), filename: 'kept.pdf', created_at: '2026-10-25T00:00:00.000Z' },
        { id: id(2), filename: 'new.pdf', created_at: '2026-10-20T00:00:00.000Z' },
        { id: id(1), filename: 'old.pdf', created_at: '2026-10-01T00:00:00.000Z' },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(
      /SECRET|13800138000|RAW-BODY|SNAPSHOT|storage_key|resume_text/,
    );
    expect(state.tables).toEqual(['upload_file']);
    expect(state.selected).toEqual(['id,filename,created_at']);
    expect(state.eqs).toEqual([`user_id=${U1}`, 'purpose=resume', 'redact_status=ok']);
    expect(state.isNull).toEqual(['resume_deleted_at']);
    expect(state.orders).toEqual(['created_at:false']);
    reset();
    seed();
    expect(await (await get('resume', U2)).json()).toEqual({
      items: [{ id: id(9), filename: 'other.pdf', created_at: '2026-10-28T00:00:00.000Z' }],
    });
  });

  it('未登录 401，不查库', async () => {
    seed();
    const res = await get('resume', null);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code?: string }).code).toBe('UNAUTHORIZED');
    expect(state.tables).toEqual([]);
  });

  it('purpose 不是 resume 时 400，不查库', async () => {
    for (const purpose of [null, '', 'jd', 'entry', 'avatar'] as const) {
      reset();
      seed();
      const res = await get(purpose);
      const body = (await res.json()) as { code?: string; details?: unknown };
      expect(res.status).toBe(400);
      expect(body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'purpose', reason: 'enum' },
      });
      expect(state.tables).toEqual([]);
    }
  });

  it('查询失败返回 500，响应和日志都不带数据库原文', async () => {
    state.errorMessage = 'leak 13800138000 resume_text_redacted SECRET';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get('resume');
    const packed = JSON.stringify(await res.json()) + spy.mock.calls.flat().join('\n');
    expect(res.status).toBe(500);
    expect(packed).not.toMatch(/13800138000|SECRET/);
    spy.mockRestore();
  });
});

/** 注入的假 ResumeListDb：记下查询链，并按 eq / is / order 过滤。 */
function listDb(rows: Row[], fail?: { code: string } | 'null') {
  const calls = {
    table: '',
    select: '',
    eqs: [] as string[],
    isNull: [] as string[],
    order: '',
  };
  const filters: Array<(row: Row) => boolean> = [];
  let sort: { column: string; ascending: boolean } | null = null;
  const query = {
    select(columns: string) {
      calls.select = columns;
      return query;
    },
    eq(column: string, value: string) {
      calls.eqs.push(`${column}=${value}`);
      filters.push((row) => row[column] === value);
      return query;
    },
    is(column: string, value: null) {
      calls.isNull.push(column);
      filters.push((row) => row[column] === value);
      return query;
    },
    order(column: string, options: { ascending: boolean }) {
      calls.order = `${column}:${options.ascending}`;
      sort = { column, ascending: options.ascending };
      return query;
    },
    then(onFulfilled: (value: { data: Row[] | null; error: { code?: string } | null }) => unknown) {
      if (fail === 'null') return Promise.resolve({ data: null, error: null }).then(onFulfilled);
      if (fail)
        return Promise.resolve({ data: rows, error: { code: fail.code } }).then(onFulfilled);
      const data = rows.filter((row) => filters.every((fn) => fn(row)));
      if (sort) {
        const { column, ascending } = sort;
        const dir = ascending ? 1 : -1;
        data.sort((a, b) => dir * String(a[column]).localeCompare(String(b[column])));
      }
      return Promise.resolve({ data, error: null }).then(onFulfilled);
    },
  };
  const db = {
    from(table: string) {
      calls.table = table;
      return query;
    },
  } as ResumeListDb;
  return { db, calls };
}

describe('listSharedResumes', () => {
  it('只留下当前用户未删除且脱敏成功的简历，按 created_at 倒序', async () => {
    const rows = [
      resume(1, { filename: 'old.pdf' }),
      resume(2, { filename: 'new.pdf', created_at: '2026-10-20T00:00:00.000Z' }),
      resume(3, { filename: 'deleted.pdf', resume_deleted_at: '2026-10-02T00:00:00.000Z' }),
      resume(4, { redact_status: 'failed' }),
      resume(5, { redact_status: 'pending' }),
      resume(6, { redact_status: null }),
      resume(7, { purpose: 'jd' }),
      resume(9, { user_id: U2, filename: 'other.pdf', created_at: '2026-10-28T00:00:00.000Z' }),
      resume(10, { filename: 'kept.pdf', created_at: '2026-10-25T00:00:00.000Z' }),
    ];
    const { db, calls } = listDb(rows);
    const items = await listSharedResumes(U1, db);
    expect(items).toEqual([
      { id: id(10), filename: 'kept.pdf', created_at: '2026-10-25T00:00:00.000Z' },
      { id: id(2), filename: 'new.pdf', created_at: '2026-10-20T00:00:00.000Z' },
      { id: id(1), filename: 'old.pdf', created_at: '2026-10-01T00:00:00.000Z' },
    ]);
    expect(JSON.stringify(items)).not.toMatch(/SECRET|13800138000|RAW-BODY|SNAPSHOT|storage_key/);
    expect(calls).toEqual({
      table: 'upload_file',
      select: 'id,filename,created_at',
      eqs: [`user_id=${U1}`, 'purpose=resume', 'redact_status=ok'],
      isNull: ['resume_deleted_at'],
      order: 'created_at:false',
    });
    const other = listDb(rows);
    await expect(listSharedResumes(U2, other.db)).resolves.toEqual([
      { id: id(9), filename: 'other.pdf', created_at: '2026-10-28T00:00:00.000Z' },
    ]);
    expect(other.calls.eqs[0]).toBe(`user_id=${U2}`);
    await expect(listSharedResumes(U1, listDb([]).db)).resolves.toEqual([]);
  });

  it('库错误、空 data、坏行都映射为 INTERNAL_ERROR，日志不带原文', async () => {
    const secret = '42501-SECRET-13800138000';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runs = [
      () => listSharedResumes(U1, listDb([resume(1)], { code: secret }).db),
      () => listSharedResumes(U1, listDb([resume(1)], 'null').db),
      () => listSharedResumes(U1, listDb([resume(1, { id: 7 })]).db),
      () => listSharedResumes(U1, listDb([resume(1, { filename: 7 })]).db),
      () => listSharedResumes(U1, listDb([resume(1, { created_at: 7 })]).db),
    ];
    try {
      for (const run of runs) {
        const err = await run().then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(err).toBeInstanceOf(HttpError);
        expect(err).toMatchObject({
          code: 'INTERNAL_ERROR',
          message: '服务暂时不可用，请稍后再试',
        });
        expect((err as HttpError).status).toBe(500);
        expect((err as HttpError).message).not.toContain(secret);
      }
      expect(spy.mock.calls.map((call) => String(call[0]))).toEqual(
        runs.map(() => '{"code":"INTERNAL_ERROR","op":"resume_list"}'),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('MSW GET /files', () => {
  it('AC-09-48 关闭上传仍返回三项字段，没有正文', async () => {
    const text = '简历正文不应出现在列表里';
    const file = mockPrep.seedFile({ filename: 'kept.pdf', text });
    const res = await fetch('http://localhost/api/v1/files?purpose=resume', {
      headers: { 'x-mock-scenario': 'resume_upload_disabled' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items).toEqual([
      { id: file.id, filename: 'kept.pdf', created_at: '2026-10-23T09:00:00.000Z' },
    ]);
    expect(JSON.stringify(body)).not.toContain(text);
  });
});
