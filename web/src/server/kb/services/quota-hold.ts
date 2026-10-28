import { HttpError } from '@/server/http/respond';
import { resolveQaDailyLimit } from '@/server/testConfig/resolve';
import type { Ctx } from '../context';
import type { QuotaSettle } from '../repo/types';
import { shanghaiDate, shanghaiDayEnd } from '../clock';
import { trackServerEvent } from './events';

/** 契约未写每分钟次数。整理同步、问答流式，各自按用户固定窗口。 */
export const ORGANIZE_RATE = { limit: 10, windowSec: 60 } as const;
export const QA_RATE = { limit: 20, windowSec: 60 } as const;
export const organizeRateKey = (userId: string) => `organize:user:${userId}`;
export const qaRateKey = (userId: string) => `qa:user:${userId}`;

export async function assertRate(
  ctx: Ctx,
  key: string,
  limit: number,
  windowSec: number,
): Promise<void> {
  const r = await ctx.rateLimit({ key, limit, windowSec });
  if (!r.ok) {
    throw new HttpError('RATE_LIMITED', '操作太频繁，请稍后再试', undefined, {
      'Retry-After': String(Math.max(1, r.retryAfterSec)),
    });
  }
}

export type QuotaKey =
  'qa_daily' | 'organize_daily' | 'ppt_daily' | 'jobprep_daily' | 'questions_daily';

/** 附录 D。失败只丢掉这一条埋点，不改预留、结算或 429。 */
async function trackQuota(
  ctx: Ctx,
  name: 'quota_warn' | 'quota_hit',
  props: { key: QuotaKey; used: number; limit: number },
): Promise<void> {
  try {
    await trackServerEvent(ctx.repo, ctx.userId, name, props);
  } catch {
    // 埋点失败不影响配额主流程。
  }
}

/**
 * 成功才结算。熔断 / 超时 / 上游错误 / 流中断走 release，used 与 reserved 回到调用前。
 * v2.7.7：warn80 只在成功结算使 used 达到 max(1, floor(limit*0.8)) 且当日
 * quota_warn_log 首次插入时为 true。预留、挂起、释放、失败不写日志，也不撤回已有日志。
 * limit ≤ 0 不提醒。同一用户、同一 kind、同一上海日只记一次。
 * 同一笔 settle 只入账一次（重复与并发都返回第一次的结果）；已 release 后再 settle 不改额度。
 * 受理时把当时的上限记在这笔预扣上。结算只读这份快照，不再读 quota_config 或测试覆盖。
 * 上限随后被修改时，已受理的预扣仍按旧值结算；新的 holdQuota 读新值。
 * quota_hit 在抛 QUOTA_EXCEEDED 时写一条，used 是已结算次数。
 * quota_warn 只在本次结算返回 warn80 时写一条，与 quota_warn_log 同一去重，每周期至多一次。
 * 重复调用同一笔 settle 不再写。埋点失败不改变返回值或错误。
 */
export async function holdQuota(ctx: Ctx, key: QuotaKey) {
  const date = shanghaiDate(ctx.clock.now());
  const limits = await ctx.repo.getQuotaLimits(ctx.userId);
  const snapshotLimit =
    key === 'qa_daily'
      ? await resolveQaDailyLimit(ctx.userId, limits[key], {
          now: () => ctx.clock.now().getTime(),
        })
      : (limits[key] ?? 0);
  const rows = await ctx.repo.getQuotaUsage(ctx.userId, date);
  const row = rows.find((r) => r.key === key);
  const used = row?.used ?? 0;
  const reserved = row?.reserved ?? 0;
  const exceeded = () =>
    new HttpError('QUOTA_EXCEEDED', '今天的次数用完了，明天 0 点（北京时间）恢复', {
      key,
      limit: snapshotLimit,
      remaining: 0,
      reset_at: shanghaiDayEnd(date),
    });
  if (used + reserved >= snapshotLimit) {
    await trackQuota(ctx, 'quota_hit', { key, used, limit: snapshotLimit });
    throw exceeded();
  }
  const ok = await ctx.repo.reserveQuota(ctx.userId, key, date);
  if (!ok) {
    await trackQuota(ctx, 'quota_hit', { key, used, limit: snapshotLimit });
    throw exceeded();
  }
  let phase: 'open' | 'settling' | 'settled' | 'released' = 'open';
  let inflight: Promise<QuotaSettle> | null = null;
  let settled: QuotaSettle | null = null;

  async function unchanged(): Promise<QuotaSettle> {
    const usage = await ctx.repo.getQuotaUsage(ctx.userId, date);
    const cell = usage.find((r) => r.key === key);
    const usedNow = cell?.used ?? 0;
    const reservedNow = cell?.reserved ?? 0;
    return { remaining: Math.max(0, snapshotLimit - usedNow - reservedNow), warn80: false };
  }

  return {
    async settle() {
      if (phase === 'settled' && settled) return settled;
      if (phase === 'settling' && inflight) return inflight;
      if (phase === 'released') return unchanged();
      phase = 'settling';
      inflight = ctx.repo.settleQuota(ctx.userId, key, date, snapshotLimit).then(
        async (r) => {
          if (r.warn80) {
            try {
              const usage = await ctx.repo.getQuotaUsage(ctx.userId, date);
              const usedNow = usage.find((item) => item.key === key)?.used ?? 0;
              await trackQuota(ctx, 'quota_warn', { key, used: usedNow, limit: snapshotLimit });
            } catch {
              // 读用量失败也不改变结算结果。
            }
          }
          settled = r;
          phase = 'settled';
          return r;
        },
        (err: unknown) => {
          phase = 'open';
          inflight = null;
          throw err;
        },
      );
      return inflight;
    },
    async release() {
      if (phase !== 'open') return;
      phase = 'released';
      await ctx.repo.releaseQuota(ctx.userId, key, date);
    },
  };
}
