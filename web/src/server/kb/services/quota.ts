import { z } from 'zod';
import { resolveQaDailyLimit } from '@/server/testConfig/resolve';
import type { Ctx } from '../context';
import { shanghaiDate, shanghaiDayEnd } from '../clock';

/** GET /quota 额度项。PPT 大纲计入 qa_daily（裁定 §9）。 */
export const quotaKeySchema = z.enum([
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
]);

export const QUOTA_KEYS = quotaKeySchema.options;

/**
 * openapi getQuota item / schema v2.2 quota_usage + quota_config：
 * used、reserved、limit，remaining = limit − (used + reserved) 且 ≥ 0。
 * warn80 对 enum 六项都返回（openapi：六项配额均适用）。
 */
export const quotaItemSchema = z.object({
  key: quotaKeySchema,
  used: z.int(),
  reserved: z.int(),
  limit: z.int(),
  remaining: z.int().min(0),
  warn80: z.boolean().optional(),
});

export const quotaResponseSchema = z.object({
  date: z.string(),
  reset_at: z.string(),
  items: z.array(quotaItemSchema),
});

export type QuotaResponse = z.infer<typeof quotaResponseSchema>;

/**
 * openapi getQuota.warn80 适用于全部六项。未列入的 key 不返回该字段。
 * v2.7.7：true 仅当已结算 used 达到线，或 quota_warn_log 已记录（不撤回）。
 * reserved 不计入这条线。
 */
const WARN_KEYS = new Set<string>([
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
]);

/**
 * v2.7.7：只看已结算 used。第 n 次 n >= max(1, floor(limit * 0.8))。
 * 预留、挂起、释放、失败都不靠这条线。limit ≤ 0 不提醒。
 * 整数比较等价于 floor(limit * 4 / 5)。
 */
function atWarnLine(used: number, limit: number): boolean {
  if (limit <= 0) return false;
  return used >= Math.max(1, Math.floor((limit * 4) / 5));
}

/** GET /quota：remaining = limit − (used + reserved)，与受理判定同口径。 */
export async function getQuota(ctx: Ctx): Promise<QuotaResponse> {
  const date = shanghaiDate(ctx.clock.now());
  const [rawLimits, usage, warns] = await Promise.all([
    ctx.repo.getQuotaLimits(ctx.userId),
    ctx.repo.getQuotaUsage(ctx.userId, date),
    ctx.repo.getQuotaWarnKinds(ctx.userId, date),
  ]);
  const limits = { ...rawLimits };
  limits.qa_daily = await resolveQaDailyLimit(ctx.userId, limits.qa_daily, {
    now: () => ctx.clock.now().getTime(),
  });
  const items = QUOTA_KEYS.map((key) => {
    const u = usage.find((x) => x.key === key);
    const used = u?.used ?? 0;
    const reserved = u?.reserved ?? 0;
    const limit = limits[key] ?? 0;
    const warn80 = WARN_KEYS.has(key)
      ? warns.includes(key) || atWarnLine(used, limit)
      : undefined;
    return {
      key,
      used,
      reserved,
      limit,
      remaining: Math.max(0, limit - (used + reserved)),
      ...(warn80 === undefined ? {} : { warn80 }),
    };
  });
  return { date, reset_at: shanghaiDayEnd(date), items };
}
