import * as envMod from '../../../src/server/testConfig/env.js';
import { describe, it, expect, vi } from 'vitest';
import { TEST_CONFIG_KEY_LIST, isTestConfigKey } from '../../../src/server/testConfig/keys.js';
import {
  isNonProdAppEnv,
  secretMatches,
  testHooksActive,
} from '../../../src/server/testConfig/env.js';
import {
  InMemoryTestConfigStore,
  PgTestConfigStore,
} from '../../../src/server/testConfig/store.js';
import { resolveConfig, TestOverlayConfigSource } from '../../../src/server/testConfig/resolve.js';
import { StaticConfigSource } from '../../../src/server/llm/config.js';

const ENV = { TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: 's', APP_ENV: 'staging' };
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';

describe('钩子 12 键名单与环境', () => {
  it('T-16-1 名单含架构师指定键与全部 *_daily', () => {
    for (const k of [
      'circuit_enabled',
      'daily_budget_usd',
      'qa_daily',
      'entries_max',
      'test_now_ms',
    ])
      expect(isTestConfigKey(k)).toBe(true);
    expect(TEST_CONFIG_KEY_LIST).toHaveLength(18);
    expect(isTestConfigKey('price_table')).toBe(false);
    expect(isTestConfigKey('__proto__')).toBe(false);
  });
  it('isProd 黑名单已删除，只保留白名单判断', () => {
    expect('isProd' in envMod).toBe(false);
  });
  it('isNonProdAppEnv 白名单：仅 staging/dev 且 VERCEL_ENV≠production', () => {
    expect(isNonProdAppEnv({ APP_ENV: 'staging' })).toBe(true);
    expect(isNonProdAppEnv({ APP_ENV: 'dev' })).toBe(true);
    expect(isNonProdAppEnv({ APP_ENV: 'dev', VERCEL_ENV: 'preview' })).toBe(true);
    const prodLike = [
      {},
      { APP_ENV: '' },
      { APP_ENV: 'prod' },
      { APP_ENV: 'production' },
      { APP_ENV: 'Staging' },
      { APP_ENV: 'stagin' },
      { APP_ENV: ' staging' },
      { APP_ENV: 'staging', VERCEL_ENV: 'production' },
      { APP_ENV: 'dev', VERCEL_ENV: 'production' },
    ];
    for (const e of prodLike) {
      expect(isNonProdAppEnv(e)).toBe(false);
      expect(testHooksActive({ TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: 's', ...e })).toBe(
        false,
      );
    }
  });
  it('prod 或未开启时钩子不生效；secret 比较', () => {
    expect(testHooksActive(ENV)).toBe(true);
    expect(testHooksActive({ ...ENV, APP_ENV: 'production' })).toBe(false);
    expect(testHooksActive({ ...ENV, VERCEL_ENV: 'production' })).toBe(false);
    expect(testHooksActive({ ...ENV, TEST_HOOKS_ENABLED: 'false' })).toBe(false);
    expect(secretMatches('a', undefined)).toBe(false);
    expect(secretMatches('abc', 'abc')).toBe(true);
  });
});

describe('读取优先级 用户级→全局→正式→默认', () => {
  it('按用户覆盖，过期后回落；entries_max 默认 null', async () => {
    let t = 0;
    const store = new InMemoryTestConfigStore();
    const read = (uid: string | null, base?: Record<string, unknown>) =>
      resolveConfig('qa_daily', uid, {
        store,
        env: ENV,
        now: () => t,
        base: async (k) => base?.[k],
      });
    expect(await read(U1)).toBe(50);
    expect(await read(U1, { qa_daily: 40 })).toBe(40);
    await store.upsert({ key: 'qa_daily', value: 20, scope_user_id: null, expires_at: null });
    await store.upsert({ key: 'qa_daily', value: 5, scope_user_id: U1, expires_at: 1000 });
    expect(await read(U1, { qa_daily: 40 })).toBe(5);
    expect(await read(U2)).toBe(20);
    t = 1000;
    expect(await read(U1)).toBe(20);
    expect(await resolveConfig('entries_max', U1, { store, env: ENV })).toBeNull();
  });
  it('钩子关闭或 prod：忽略残留覆盖且不读 store', async () => {
    const store = new InMemoryTestConfigStore();
    await store.upsert({ key: 'qa_daily', value: 1, scope_user_id: U1, expires_at: null });
    const get = vi.spyOn(store, 'get');
    for (const env of [
      { ...ENV, TEST_HOOKS_ENABLED: 'false' },
      { ...ENV, APP_ENV: 'production' },
    ])
      expect(await resolveConfig('qa_daily', U1, { store, env })).toBe(50);
    expect(get).not.toHaveBeenCalled();
  });
  it('网关叠加：钩子关闭时忽略全局测试覆盖，开启时生效', async () => {
    const store = new InMemoryTestConfigStore();
    await store.upsert({
      key: 'circuit_enabled',
      value: true,
      scope_user_id: null,
      expires_at: null,
    });
    const base = new StaticConfigSource({ circuit_enabled: false });
    const off = new TestOverlayConfigSource(base, store, { TEST_HOOKS_ENABLED: 'false' });
    expect((await off.getAll())['circuit_enabled']).toBe(false);
    const on = new TestOverlayConfigSource(base, store, ENV);
    expect((await on.getAll())['circuit_enabled']).toBe(true);
  });
});

describe('PgTestConfigStore（桩）SQL 形状', () => {
  it('upsert/get/remove 参数正确', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const row = { n: 1, key: 'qa_daily', value: 5, scope_user_id: U1, expires_at: null };
    const s = new PgTestConfigStore({
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [row] };
      },
    });
    await s.upsert({ key: 'qa_daily', value: 5, scope_user_id: U1, expires_at: 0 });
    expect(calls[0]!.sql).toContain('test_config_override');
    expect(calls[0]!.params[1]).toBe('5');
    expect((await s.get('qa_daily', U1, 0))?.value).toBe(5);
    expect(await s.remove(U1)).toBe(1);
  });
});
