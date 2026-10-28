/**
 * 进程内滑动窗口，只给内存店和它的测试用。
 * Supabase 店的校验 IP 限流不走这里，改调已有的 0008 rate_limit_hit
 * （key otp_verify_ip:<ip>，固定 3600 秒）。产品裁定用固定窗，不再做滑动窗。
 */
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
