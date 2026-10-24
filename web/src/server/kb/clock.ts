import {
  secretMatches,
  testHooksActive,
  TEST_HOOKS_SECRET_HEADER,
  type Env,
} from '../testConfig/env.js';

/** 可注入时钟（技术方案 §3 测试钩子 1）。X-Test-Now 只在 testHooksActive 且密钥匹配时覆盖。 */

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export const X_TEST_NOW_HEADER = 'x-test-now';

/** ISO-8601 → Date。空串或解析失败返回 null。 */
export function parseTestNow(raw: string | null | undefined): Date | null {
  if (!raw || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? null : new Date(ms);
}

/** 固定时刻。每次 now() 返回新的 Date，避免调用方改掉共享实例。 */
export function clockAt(ms: number): Clock {
  return { now: () => new Date(ms) };
}

/**
 * 请求时钟。钩子关闭时忽略头和 testNowMs。
 * 头优先于 test_now_ms；密钥不匹配或头非法则忽略头。0 是合法时刻，null 表示不覆盖。
 */
export function clockForRequest(
  req: { headers: { get(name: string): string | null } },
  env: Env = process.env,
  testNowMs?: number | null,
  base: Clock = systemClock,
): Clock {
  if (!testHooksActive(env)) return base;
  const header = req.headers.get(X_TEST_NOW_HEADER);
  if (
    header !== null &&
    secretMatches(req.headers.get(TEST_HOOKS_SECRET_HEADER), env['TEST_HOOKS_SECRET'])
  ) {
    const parsed = parseTestNow(header);
    if (parsed) return clockAt(parsed.getTime());
  }
  if (typeof testNowMs === 'number' && Number.isInteger(testNowMs) && testNowMs >= 0)
    return clockAt(testNowMs);
  return base;
}

const SH_OFFSET_MS = 8 * 3600 * 1000;
/** Asia/Shanghai 日期（YYYY-MM-DD），日限额按此重置。 */
export function shanghaiDate(d: Date): string {
  return new Date(d.getTime() + SH_OFFSET_MS).toISOString().slice(0, 10);
}
/** 等价 SQL quota_day_end(d)：该上海日次日 0 点（UTC 表示）。 */
export function shanghaiDayEnd(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86400000 - SH_OFFSET_MS).toISOString();
}
