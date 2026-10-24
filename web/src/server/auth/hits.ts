/** 进程内滑动窗口。otp_verify_attempt 没有 IP 列，且本任务不能加迁移。 */
// TODO: 多实例共享计数等迁移编号（放到第一阶段之后）
export class HitWindow {
  private byKey = new Map<string, number[]>();

  count(key: string, sinceMs: number): { count: number; oldestMs: number | null } {
    const xs = (this.byKey.get(key) ?? []).filter((t) => t >= sinceMs);
    if (xs.length === 0) return { count: 0, oldestMs: null };
    return { count: xs.length, oldestMs: Math.min(...xs) };
  }

  add(key: string, atMs: number): void {
    const keep = (this.byKey.get(key) ?? []).filter((t) => t >= atMs - 3_600_000);
    keep.push(atMs);
    this.byKey.set(key, keep);
  }
}
