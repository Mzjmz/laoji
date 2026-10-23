import { describe, it, expect, vi } from 'vitest';
import {
  handlePut,
  handleDelete,
  InMemoryTestConfigStore,
  resolveConfig,
  TestOverlayConfigSource,
  TEST_CONFIG_KEY_LIST,
  isTestConfigKey,
  secretMatches,
  PgTestConfigStore,
} from '../../../src/server/testConfig/index.js';
import {
  ConfigProvider,
  StaticConfigSource,
  invalidateConfigCaches,
} from '../../../src/server/llm/index.js';

const SECRET = 's3cret-for-tests';
const ENV = { TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: SECRET, APP_ENV: 'staging' };
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const URL_ = 'http://localhost/api/internal/test/config';
function req(method: 'PUT' | 'DELETE', body?: unknown, secret: string | null = SECRET) {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) h['x-test-hooks-secret'] = secret;
  return new Request(URL_, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
function setup(env: Record<string, string | undefined> = ENV) {
  let t = Date.parse('2026-10-23T10:00:00Z');
  const now = () => t;
  const store = new InMemoryTestConfigStore();
  const flush = vi.fn();
  const d = { store, env, now, flush };
  const read = (
    key: Parameters<typeof resolveConfig>[0],
    uid: string | null,
    base?: Record<string, unknown>,
  ) => resolveConfig(key, uid, { store, env, now, base: async (k) => base?.[k] });
  return {
    d,
    store,
    read,
    flush,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('钩子 12 键名单', () => {
  it('T-16-1 名单含架构师指定键与全部 *_daily', () => {
    for (const k of [
      'circuit_enabled',
      'daily_budget_usd',
      'resume_upload_enabled',
      'job_step_retry_daily',
      'jobprep_daily',
      'qa_daily',
      'job_cards_max',
      'feature_questions_enabled',
      'feature_p1_1b_enabled',
      'feature_p1_1d_enabled',
      'organize_daily',
      'questions_daily',
      'ppt_daily',
      'export_daily',
      'otp_email_daily',
      'job_step_retry_user_daily',
      'entries_max',
    ])
      expect(isTestConfigKey(k)).toBe(true);
    expect(TEST_CONFIG_KEY_LIST).toHaveLength(17);
    expect(isTestConfigKey('price_table')).toBe(false);
    expect(isTestConfigKey('__proto__')).toBe(false);
  });
  it('T-16-1 非名单键 400 VALIDATION_ERROR（扁平错误体）', async () => {
    const { d } = setup();
    const r = await handlePut(req('PUT', { key: 'model_routes', value: 1 }), d);
    expect(r.status).toBe(400);
    const j = await r.json();
    expect(j.code).toBe('VALIDATION_ERROR');
    expect(j.error).toBeUndefined();
  });
  it('值类型不合法 400', async () => {
    const { d } = setup();
    expect((await handlePut(req('PUT', { key: 'qa_daily', value: '5' }), d)).status).toBe(400);
    expect((await handlePut(req('PUT', { key: 'qa_daily', value: 1.5 }), d)).status).toBe(400);
    expect(
      (await handlePut(req('PUT', { key: 'feature_questions_enabled', value: 1 }), d)).status,
    ).toBe(400);
    expect(
      (await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: 'abc' }), d)).status,
    ).toBe(400);
    expect(
      (await handlePut(req('PUT', { key: 'qa_daily', value: 5, flush_cache: 'yes' }), d)).status,
    ).toBe(400);
  });
});

describe('entries_max', () => {
  it('默认 null，支持 scope_user_id；数字覆盖只影响该用户', async () => {
    const { d, read } = setup();
    expect(await read('entries_max', U1)).toBeNull();
    expect(
      (await handlePut(req('PUT', { key: 'entries_max', value: null, scope_user_id: U1 }), d))
        .status,
    ).toBe(200);
    await handlePut(req('PUT', { key: 'entries_max', value: 10000, scope_user_id: U2 }), d);
    expect(await read('entries_max', U1)).toBeNull();
    expect(await read('entries_max', U2)).toBe(10000);
    expect(await read('entries_max', null, { entries_max: null })).toBeNull();
  });
});

describe('覆盖与优先级', () => {
  it('T-16-1 qa_daily=5 scope_user_id=本账号：只影响本人，读取 用户级→全局→正式→默认', async () => {
    const { d, read } = setup();
    expect(await read('qa_daily', U1)).toBe(50);
    expect(await read('qa_daily', U1, { qa_daily: 40 })).toBe(40);
    expect((await handlePut(req('PUT', { key: 'qa_daily', value: 20 }), d)).status).toBe(200);
    expect(await read('qa_daily', U1, { qa_daily: 40 })).toBe(20);
    const r = await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1 }), d);
    expect(r.status).toBe(200);
    expect((await r.json()).expires_at).toBe('2026-10-24T10:00:00.000Z');
    expect(await read('qa_daily', U1)).toBe(5);
    expect(await read('qa_daily', U2)).toBe(20);
    expect(await read('qa_daily', null)).toBe(20);
  });
  it('T-G-18 功能开关与限额按用户覆盖互不干扰', async () => {
    const { d, read } = setup();
    await handlePut(
      req('PUT', { key: 'feature_p1_1b_enabled', value: true, scope_user_id: U1 }),
      d,
    );
    await handlePut(req('PUT', { key: 'jobprep_daily', value: 2, scope_user_id: U2 }), d);
    expect(await read('feature_p1_1b_enabled', U1)).toBe(true);
    expect(await read('feature_p1_1b_enabled', U2)).toBe(false);
    expect(await read('jobprep_daily', U1)).toBe(10);
    expect(await read('jobprep_daily', U2)).toBe(2);
  });
  it('T-16-1 用户级默认 24h 过期', async () => {
    const { d, read, advance } = setup();
    await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1 }), d);
    advance(24 * 3600_000 - 1);
    expect(await read('qa_daily', U1)).toBe(5);
    advance(1);
    expect(await read('qa_daily', U1)).toBe(50);
  });
  it('ttl_seconds 只允许用户级', async () => {
    const { d, read, advance } = setup();
    expect(
      (await handlePut(req('PUT', { key: 'qa_daily', value: 5, ttl_seconds: 60 }), d)).status,
    ).toBe(400);
    await handlePut(
      req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1, ttl_seconds: 60 }),
      d,
    );
    advance(60_000);
    expect(await read('qa_daily', U1)).toBe(50);
  });
});

describe('DELETE', () => {
  it('T-16-1/T-G-18 按 scope_user_id 清除，不影响他人与全局', async () => {
    const { d, read } = setup();
    await handlePut(req('PUT', { key: 'qa_daily', value: 7 }), d);
    await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1 }), d);
    await handlePut(
      req('PUT', { key: 'feature_questions_enabled', value: true, scope_user_id: U1 }),
      d,
    );
    await handlePut(req('PUT', { key: 'qa_daily', value: 3, scope_user_id: U2 }), d);
    const r = await handleDelete(req('DELETE', { scope_user_id: U1 }), d);
    expect(await r.json()).toMatchObject({ removed: 2, scope_user_id: U1 });
    expect(await read('qa_daily', U1)).toBe(7);
    expect(await read('feature_questions_enabled', U1)).toBe(false);
    expect(await read('qa_daily', U2)).toBe(3);
  });
  it('不带 scope 清全局测试覆盖；也支持 query 参数', async () => {
    const { d, read } = setup();
    await handlePut(req('PUT', { key: 'qa_daily', value: 7 }), d);
    await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1 }), d);
    expect((await (await handleDelete(req('DELETE'), d)).json()).removed).toBe(1);
    expect(await read('qa_daily', U2)).toBe(50);
    expect(await read('qa_daily', U1)).toBe(5);
    const q = new Request(`${URL_}?scope_user_id=${U1}`, {
      method: 'DELETE',
      headers: { 'x-test-hooks-secret': SECRET },
    });
    expect((await (await handleDelete(q, d)).json()).removed).toBe(1);
  });
});

describe('鉴权与环境', () => {
  it('secret 错误或缺失 401 UNAUTHORIZED', async () => {
    const { d } = setup();
    for (const s of ['wrong', '', null]) {
      const r = await handlePut(req('PUT', { key: 'qa_daily', value: 5 }, s), d);
      expect(r.status).toBe(401);
      expect((await r.json()).code).toBe('UNAUTHORIZED');
    }
    expect((await handleDelete(req('DELETE', {}, 'wrong'), d)).status).toBe(401);
  });
  it('未配置 TEST_HOOKS_SECRET 时一律 401', async () => {
    const { d } = setup({ TEST_HOOKS_ENABLED: 'true' });
    expect((await handlePut(req('PUT', { key: 'qa_daily', value: 5 }), d)).status).toBe(401);
    expect(secretMatches('a', undefined)).toBe(false);
    expect(secretMatches('abc', 'abc')).toBe(true);
  });
  it('TEST_HOOKS 关闭：写入 404，读取忽略残留覆盖（含用户级与全局）', async () => {
    const on = setup();
    await handlePut(req('PUT', { key: 'qa_daily', value: 5, scope_user_id: U1 }), on.d);
    await handlePut(req('PUT', { key: 'circuit_enabled', value: true }), on.d);
    const offEnv = { ...ENV, TEST_HOOKS_ENABLED: 'false' };
    const off = { ...on.d, env: offEnv };
    const r = await handlePut(req('PUT', { key: 'qa_daily', value: 1 }), off);
    expect(r.status).toBe(404);
    expect((await r.json()).code).toBe('NOT_FOUND');
    expect((await handleDelete(req('DELETE', { scope_user_id: U1 }), off)).status).toBe(404);
    expect(await resolveConfig('qa_daily', U1, { store: on.store, env: offEnv })).toBe(50);
    expect(await resolveConfig('circuit_enabled', null, { store: on.store, env: offEnv })).toBe(
      false,
    );
    const get = vi.spyOn(on.store, 'get');
    await resolveConfig('qa_daily', U1, { store: on.store, env: offEnv });
    expect(get).not.toHaveBeenCalled();
    get.mockClear();
    await resolveConfig('qa_daily', U1, {
      store: on.store,
      env: { TEST_HOOKS_ENABLED: '1', TEST_HOOKS_SECRET: SECRET },
    });
    expect(get).not.toHaveBeenCalled();
  });
  it('prod 下 404，即便 TEST_HOOKS_ENABLED=true 且 secret 正确；读取也忽略覆盖', async () => {
    for (const p of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }]) {
      const env = { ...ENV, ...p };
      const { d, store } = setup(env);
      expect((await handlePut(req('PUT', { key: 'qa_daily', value: 5 }), d)).status).toBe(404);
      expect((await handleDelete(req('DELETE'), d)).status).toBe(404);
      await store.upsert({ key: 'qa_daily', value: 1, scope_user_id: U1, expires_at: null });
      expect(await resolveConfig('qa_daily', U1, { store, env })).toBe(50);
    }
  });
});

describe('flush_cache 与网关配置', () => {
  it('flush_cache 默认 false 不清缓存；true 时清', async () => {
    const { d, flush } = setup();
    expect(
      (await (await handlePut(req('PUT', { key: 'circuit_enabled', value: true }), d)).json())
        .cache_flushed,
    ).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    await handlePut(req('PUT', { key: 'circuit_enabled', value: true, flush_cache: true }), d);
    await handleDelete(req('DELETE', { flush_cache: true }), d);
    expect(flush).toHaveBeenCalledTimes(2);
  });
  it('T-16-1 flush_cache=true 后网关 5 秒缓存立即失效，无需等待', async () => {
    const store = new InMemoryTestConfigStore();
    let t = 0;
    const cp = new ConfigProvider(
      new TestOverlayConfigSource(new StaticConfigSource({}), store, ENV),
      5_000,
      () => t,
    );
    expect((await cp.get()).circuit_enabled).toBe(false);
    // 不 flush：5 秒内仍是旧值
    await handlePut(req('PUT', { key: 'circuit_enabled', value: true }), { store, env: ENV });
    t = 1000;
    expect((await cp.get()).circuit_enabled).toBe(false);
    // flush（走默认的 invalidateConfigCaches）
    await handlePut(req('PUT', { key: 'daily_budget_usd', value: 0, flush_cache: true }), {
      store,
      env: ENV,
    });
    t = 1001;
    const c = await cp.get();
    expect(c.circuit_enabled).toBe(true);
    expect(c.daily_budget_usd).toBe(0);
  });
  it('网关叠加：钩子关闭时忽略全局测试覆盖', async () => {
    const store = new InMemoryTestConfigStore();
    await store.upsert({
      key: 'circuit_enabled',
      value: true,
      scope_user_id: null,
      expires_at: null,
    });
    const src = new TestOverlayConfigSource(
      new StaticConfigSource({ circuit_enabled: false }),
      store,
      { TEST_HOOKS_ENABLED: 'false' },
    );
    expect((await src.getAll())['circuit_enabled']).toBe(false);
    invalidateConfigCaches();
  });
});

describe('PgTestConfigStore（桩）SQL 形状', () => {
  it('upsert/get/remove 参数正确', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const db = {
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return {
          rows: [
            {
              n: 1,
              key: 'qa_daily',
              value: 5,
              scope_user_id: U1,
              expires_at: '2026-10-24T10:00:00Z',
            },
          ],
        };
      },
    };
    const s = new PgTestConfigStore(db);
    await s.upsert({ key: 'qa_daily', value: 5, scope_user_id: U1, expires_at: 0 });
    expect(calls[0]!.sql).toContain('test_config_override');
    expect(calls[0]!.params[1]).toBe('5');
    expect((await s.get('qa_daily', U1, 0))?.value).toBe(5);
    expect(await s.remove(U1)).toBe(1);
  });
});
