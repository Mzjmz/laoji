/** Asia/Shanghai 日历日。该时区无夏令时，固定 UTC+8，不用浏览器本地时区。 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiQuotaDay(now = new Date()): string {
  return new Date(now.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}
