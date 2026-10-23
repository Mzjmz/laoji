import type { Ctx } from '../context';
import { shanghaiDate, shanghaiDayEnd } from '../clock';

/** export_daily 不返回（导出为 P1，额度卡隐藏，裁定 §2）；PPT 大纲计入 qa_daily（裁定 §9）。 */
export const QUOTA_KEYS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
] as const;
const WARN_KEYS = new Set<string>(['jobprep_daily', 'questions_daily']);

/** GET /quota：remaining = limit − (used + reserved)，与受理判定同口径；warn80 仅 jobprep/questions，读 quota_warn_log。 */
export async function getQuota(ctx: Ctx) {
  const date = shanghaiDate(ctx.clock.now());
  const [limits, usage, warns] = await Promise.all([
    ctx.repo.getQuotaLimits(ctx.userId),
    ctx.repo.getQuotaUsage(ctx.userId, date),
    ctx.repo.getQuotaWarnKinds(ctx.userId, date),
  ]);
  const items = QUOTA_KEYS.map((key) => {
    const u = usage.find((x) => x.key === key);
    const used = u?.used ?? 0;
    const reserved = u?.reserved ?? 0;
    const limit = limits[key] ?? 0;
    return {
      key,
      used,
      reserved,
      limit,
      remaining: Math.max(0, limit - (used + reserved)),
      ...(WARN_KEYS.has(key) ? { warn80: warns.includes(key) } : {}),
    };
  });
  return { date, reset_at: shanghaiDayEnd(date), items };
}
