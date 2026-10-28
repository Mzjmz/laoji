/**
 * warn80 线：max(1, floor(limit * 0.8))。
 * 整数式 floor(limit * 8 / 10)，与 floor(limit * 4 / 5) 相同。
 * limit ≤ 0 没有线。
 */
export function warn80Line(limit: number): number {
  return Math.max(1, Math.floor((limit * 8) / 10));
}

/**
 * 成功结算后的一次性标记。
 * 结算后的已用达到线，且当天还没有 quota_warn_log，才为 true。
 * 预留、释放、失败不调用这里。limit ≤ 0 不记。
 */
export function shouldLogWarn80(usedAfter: number, limit: number, logged: boolean): boolean {
  if (limit <= 0 || logged) return false;
  return usedAfter >= warn80Line(limit);
}

/**
 * GET /quota 的粘性 warn80。只看已结算 used，或当天已有日志。
 * 预留不计入。limit ≤ 0 不提醒，已有日志也不再亮。
 */
export function stickyWarn80(used: number, limit: number, logged: boolean): boolean {
  if (limit <= 0) return false;
  return logged || used >= warn80Line(limit);
}
