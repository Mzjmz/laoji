import { describe, expect, it } from 'vitest';
import {
  clockAt,
  clockForRequest,
  parseTestNow,
  shanghaiDate,
} from '../../../src/server/kb/clock.js';
import { MAX_TEST_NOW_MS, normalizeValue } from '../../../src/server/testConfig/keys.js';
import {
  handlePut,
  resolveConfig,
  InMemoryTestConfigStore,
} from '../../../src/server/testConfig/index.js';

const SECRET = 's3cret-for-tests';
const ENV = { TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: SECRET, APP_ENV: 'staging' };
const NOW = '2026-10-25T00:00:01+08:00';
const NOW_MS = Date.parse(NOW);
const U1 = '11111111-1111-1111-1111-111111111111';

function req(headers: Record<string, string> = {}) {
  return new Request('http://local/search', { headers });
}

describe('钩子 1 可注入时钟', () => {
  it('解析 ISO-8601；空串和垃圾返回 null', () => {
    expect(parseTestNow(NOW)?.toISOString()).toBe(new Date(NOW_MS).toISOString());
    expect(parseTestNow('  ')).toBeNull();
    expect(parseTestNow('not-a-date')).toBeNull();
    expect(parseTestNow(null)).toBeNull();
  });

  it('X-Test-Now 加密钥覆盖；上海日界用这个时刻', () => {
    const clock = clockForRequest(req({ 'X-Test-Now': NOW, 'X-Test-Hooks-Secret': SECRET }), ENV);
    expect(clock.now().toISOString()).toBe(new Date(NOW_MS).toISOString());
    expect(clock.now()).not.toBe(clock.now());
    expect(shanghaiDate(clock.now())).toBe('2026-10-25');
  });

  it('密钥不对、头非法、或钩子关闭时不用头', () => {
    const base = clockAt(50);
    expect(
      clockForRequest(req({ 'X-Test-Now': NOW, 'X-Test-Hooks-Secret': 'nope' }), ENV, null, base)
        .now()
        .getTime(),
    ).toBe(50);
    expect(
      clockForRequest(req({ 'X-Test-Now': 'nope', 'X-Test-Hooks-Secret': SECRET }), ENV, null, base)
        .now()
        .getTime(),
    ).toBe(50);
    const prod = clockForRequest(
      req({ 'X-Test-Now': NOW, 'X-Test-Hooks-Secret': SECRET }),
      { ...ENV, APP_ENV: 'production' },
      NOW_MS,
      base,
    );
    expect(prod.now().getTime()).toBe(50);
    expect(
      clockForRequest(req({ 'X-Test-Now': NOW, 'X-Test-Hooks-Secret': SECRET }), {
        ...ENV,
        TEST_HOOKS_ENABLED: 'false',
      })
        .now()
        .getTime(),
    ).toBeGreaterThan(Date.now() - 5_000);
  });

  it('没有头时用 test_now_ms；0 是合法时刻；头优先', () => {
    expect(clockForRequest(req(), ENV, NOW_MS).now().getTime()).toBe(NOW_MS);
    expect(clockForRequest(req(), ENV, 0).now().getTime()).toBe(0);
    expect(clockForRequest(req(), ENV, null).now().getTime()).toBeGreaterThan(Date.now() - 5_000);
    expect(
      clockForRequest(req({ 'X-Test-Now': NOW, 'X-Test-Hooks-Secret': SECRET }), ENV, 0)
        .now()
        .getTime(),
    ).toBe(NOW_MS);
  });

  it('test_now_ms 只新增：null 清空，超上限与小数 400，用户级覆盖可读', async () => {
    expect(normalizeValue('test_now_ms', null)).toBeNull();
    expect(normalizeValue('test_now_ms', NOW_MS)).toBe(NOW_MS);
    expect(normalizeValue('test_now_ms', 1.5)).toBeUndefined();
    expect(normalizeValue('test_now_ms', -1)).toBeUndefined();
    expect(normalizeValue('test_now_ms', MAX_TEST_NOW_MS + 1)).toBeUndefined();
    expect(normalizeValue('qa_daily', 100_001)).toBeUndefined();
    const store = new InMemoryTestConfigStore();
    const d = { store, env: ENV };
    const put = await handlePut(
      new Request('http://local/api/internal/test/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-test-hooks-secret': SECRET },
        body: JSON.stringify({ key: 'test_now_ms', value: NOW_MS, scope_user_id: U1 }),
      }),
      d,
    );
    expect(put.status).toBe(200);
    const tooBig = await handlePut(
      new Request('http://local/api/internal/test/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-test-hooks-secret': SECRET },
        body: JSON.stringify({ key: 'test_now_ms', value: 1.5 }),
      }),
      d,
    );
    expect(tooBig.status).toBe(400);
    expect(await resolveConfig('test_now_ms', U1, { store, env: ENV })).toBe(NOW_MS);
    expect(await resolveConfig('test_now_ms', null, { store, env: ENV })).toBeNull();
    expect(
      await resolveConfig('test_now_ms', U1, { store, env: { ...ENV, APP_ENV: 'production' } }),
    ).toBeNull();
  });
});
