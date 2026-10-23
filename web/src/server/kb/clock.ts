/** 可注入时钟（技术方案 §3 测试钩子 1）；X-Test-Now 头的解析由 TEST_HOOKS 线实现。 */
export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

const SH_OFFSET_MS = 8 * 3600 * 1000;
/** Asia/Shanghai 日期（YYYY-MM-DD），日限额按此重置。 */
export function shanghaiDate(d: Date): string {
  return new Date(d.getTime() + SH_OFFSET_MS).toISOString().slice(0, 10);
}
/** 等价 SQL quota_day_end(d)：该上海日次日 0 点（UTC 表示）。 */
export function shanghaiDayEnd(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86400000 - SH_OFFSET_MS).toISOString();
}
