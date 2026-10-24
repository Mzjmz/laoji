import { z } from 'zod';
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
 * used、reserved、limit，remaining = limit − (used + reserved) 且 ≥ 0。warn80 可选。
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

/** warn80 仅 jobprep/questions，读 quota_warn_log。 */
const WARN_KEYS = new Set<string>(['jobprep_daily', 'questions_daily']);

/** GET /quota：remaining = limit − (used + reserved)，与受理判定同口径。 */
export async function getQuota(ctx: Ctx): Promise<QuotaResponse> {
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
