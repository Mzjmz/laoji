import { afterEach, describe, expect, it, vi } from 'vitest';
import { DELETE, PUT } from '@/app/api/internal/test/config/route';
import {
  InMemoryTestConfigStore,
  getTestConfigStore,
  setTestConfigStore,
} from '@/server/testConfig/store';
import {
  PgTestConfigStore,
  type TestConfigDb,
  type TestConfigQuery,
} from '@/server/testConfig/pg-store';

const SECRET = 'pg-store-test-secret';
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const URL_ = 'http://localhost/api/internal/test/config';
const PAST = Date.parse('2000-01-01T00:00:00.000Z');
const FUTURE = Date.parse('2999-01-01T00:00:00.000Z');

type Row = Record<string, unknown>;

function fakeDb(): TestConfigDb {
  const rows: Row[] = [];
  let seq = 1;
  return {
    from(table: string): TestConfigQuery {
      if (table !== 'test_config_override') throw new Error(`unexpected table ${table}`);
      const filters: { kind: 'eq' | 'is'; column: string; value: unknown }[] = [];
      let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
      let payload: Row | null = null;
      const match = (row: Row) =>
        filters.every((f) => (f.kind === 'is' ? row[f.column] == null : row[f.column] === f.value));
      const exec = (): Row[] => {
        if (op === 'insert' && payload) {
          const row = { id: seq++, ...payload };
          rows.push(row);
          return [{ ...row }];
        }
        if (op === 'update' && payload) {
          return rows.filter(match).map((row) => Object.assign(row, payload));
        }
        if (op === 'delete') {
          const hit = rows.filter(match);
          for (const row of hit) rows.splice(rows.indexOf(row), 1);
          return hit.map((row) => ({ ...row }));
        }
        return rows.filter(match).map((row) => ({ ...row }));
      };
      const q: TestConfigQuery = {
        select() {
          return q;
        },
        insert(row) {
          op = 'insert';
          payload = { ...row };
          return q;
        },
        update(row) {
          op = 'update';
          payload = { ...row };
          return q;
        },
        delete() {
          op = 'delete';
          return q;
        },
        eq(column, value) {
          filters.push({ kind: 'eq', column, value });
          return q;
        },
        is(column, value) {
          filters.push({ kind: 'is', column, value });
          return q;
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve({ data: exec(), error: null }).then(onFulfilled, onRejected);
        },
      };
      return q;
    },
  };
}

function putReq(body: unknown) {
  return new Request(URL_, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-test-hooks-secret': SECRET },
    body: JSON.stringify(body),
  });
}

function deleteReq() {
  return new Request(URL_, { method: 'DELETE', headers: { 'x-test-hooks-secret': SECRET } });
}

describe('PgTestConfigStore 共享假 client', () => {
  it('两个实例互相看见覆盖，过期行不返回，再次写入仍是一行', async () => {
    const db = fakeDb();
    const a = new PgTestConfigStore(db);
    const b = new PgTestConfigStore(db);
    await a.upsert({ key: 'qa_daily', value: 5, scope_user_id: U1, expires_at: PAST });
    expect(await b.get('qa_daily', U1, PAST)).toBeUndefined();
    await a.upsert({ key: 'qa_daily', value: 6, scope_user_id: U1, expires_at: FUTURE });
    expect((await b.get('qa_daily', U1, FUTURE - 1))?.value).toBe(6);
    expect(await b.get('qa_daily', U1, FUTURE)).toBeUndefined();
    await b.upsert({ key: 'qa_daily', value: 9, scope_user_id: U2, expires_at: FUTURE });
    expect((await a.get('qa_daily', U1, PAST))?.value).toBe(6);
    expect((await a.get('qa_daily', U2, PAST))?.value).toBe(9);
    await a.upsert({
      key: 'circuit_enabled',
      value: true,
      scope_user_id: null,
      expires_at: null,
    });
    await a.upsert({
      key: 'daily_budget_usd',
      value: 1,
      scope_user_id: null,
      expires_at: PAST,
    });
    expect(await b.listGlobal()).toEqual([
      expect.objectContaining({ key: 'circuit_enabled', value: true, scope_user_id: null }),
    ]);
    expect(await b.remove(U1, 'qa_daily')).toBe(1);
    expect(await a.get('qa_daily', U1, PAST)).toBeUndefined();
    expect((await a.get('qa_daily', U2, PAST))?.value).toBe(9);
    expect(await a.remove(null)).toBe(2);
    expect(await b.listGlobal()).toEqual([]);
    expect((await b.get('qa_daily', U2, PAST))?.value).toBe(9);
  });
});

describe('getTestConfigStore', () => {
  afterEach(() => {
    setTestConfigStore(undefined);
  });

  it('钩子开启且有 service key 时用 Pg，否则内存；注入优先', () => {
    const pgEnv = {
      TEST_HOOKS_ENABLED: 'true',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'svc',
      APP_ENV: 'dev',
    };
    expect(getTestConfigStore({ TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' })).toBeInstanceOf(
      InMemoryTestConfigStore,
    );
    setTestConfigStore(undefined);
    expect(getTestConfigStore({ ...pgEnv, TEST_HOOKS_ENABLED: '1' })).toBeInstanceOf(
      InMemoryTestConfigStore,
    );
    setTestConfigStore(undefined);
    expect(getTestConfigStore({ ...pgEnv, SUPABASE_SERVICE_ROLE_KEY: '' })).toBeInstanceOf(
      InMemoryTestConfigStore,
    );
    setTestConfigStore(undefined);
    expect(getTestConfigStore(pgEnv)).toBeInstanceOf(PgTestConfigStore);
    const custom = new InMemoryTestConfigStore();
    setTestConfigStore(custom);
    expect(getTestConfigStore(pgEnv)).toBe(custom);
  });
});

describe('internal/test/config 路由', () => {
  afterEach(() => {
    setTestConfigStore(undefined);
    vi.unstubAllEnvs();
  });

  it('钩子开启时写入当前 store', async () => {
    const store = new InMemoryTestConfigStore();
    setTestConfigStore(store);
    vi.stubEnv('TEST_HOOKS_ENABLED', 'true');
    vi.stubEnv('TEST_HOOKS_SECRET', SECRET);
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
    const res = await PUT(putReq({ key: 'qa_daily', value: 5 }));
    expect(res.status).toBe(200);
    expect((await store.get('qa_daily', null, Date.now()))?.value).toBe(5);
  });

  it('生产和钩子关闭时仍 404', async () => {
    vi.stubEnv('TEST_HOOKS_SECRET', SECRET);
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'svc');
    const cases = [
      { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'production', VERCEL_ENV: '' },
      { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev', VERCEL_ENV: 'production' },
      { TEST_HOOKS_ENABLED: 'false', APP_ENV: 'dev', VERCEL_ENV: '' },
      { TEST_HOOKS_ENABLED: '', APP_ENV: 'dev', VERCEL_ENV: '' },
    ];
    for (const env of cases) {
      setTestConfigStore(undefined);
      vi.stubEnv('TEST_HOOKS_ENABLED', env.TEST_HOOKS_ENABLED);
      vi.stubEnv('APP_ENV', env.APP_ENV);
      vi.stubEnv('VERCEL_ENV', env.VERCEL_ENV);
      const put = await PUT(putReq({ key: 'qa_daily', value: 1 }));
      const del = await DELETE(deleteReq());
      expect(put.status).toBe(404);
      expect(del.status).toBe(404);
      expect((await put.json()).code).toBe('NOT_FOUND');
      expect((await del.json()).code).toBe('NOT_FOUND');
    }
  });
});
