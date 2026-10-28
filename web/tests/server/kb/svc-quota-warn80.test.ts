/**
 * AC-16-6：六项默认上限，threshold = max(1, floor(limit * 0.8))。
 * used 为阈值下一档时 warn80 false；达到或超过且 remaining > 0 时 true。
 * 架构 19:13：remaining = 0 时 warn80 仍为 true。不把用尽断言成 false。
 * getQuota 只读额度。跨过 80% 的 quota_warn 在结算时写入，同一上海日去重。
 */
import { describe, expect, it } from 'vitest';
import { shanghaiDate } from '@/server/kb/clock';
import {
  QUOTA_KEYS,
  getQuota,
  quotaResponseSchema,
  type QuotaResponse,
} from '@/server/kb/services/quota';
import { UID, memCtx } from './helpers';

const DAY = `${UID}:2026-10-28`;

const LIMITS = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
} as const;

type QuotaKey = (typeof QUOTA_KEYS)[number];

function threshold(limit: number): number {
  return Math.max(1, Math.floor(limit * 0.8));
}

/** 低于线 false。线上与线以上为 true，用尽也是 true。 */
function expectWarn(used: number, limit: number): boolean {
  return used >= threshold(limit);
}

function boundaryName(key: QuotaKey, used: number, limit: number): string {
  const line = threshold(limit);
  const remaining = limit - used;
  if (remaining === 0) return `AC-16-6 ${key} used=${used} 用尽 remaining=0 时 warn80 仍为 true`;
  if (used < line) return `AC-16-6 ${key} used=${used} 低于阈值 ${line} 不提醒`;
  return `AC-16-6 ${key} used=${used} 达到或超过阈值 ${line} 且剩余 ${remaining} 时 warn80`;
}

const boundary = QUOTA_KEYS.flatMap((key) => {
  const limit = LIMITS[key];
  const line = threshold(limit);
  return [line - 1, line, line + 1].map((used) => ({
    name: boundaryName(key, used, limit),
    key,
    used,
    limit,
    remaining: limit - used,
    warn80: expectWarn(used, limit),
  }));
});

async function load(
  usage: { key: string; used: number; reserved: number }[],
): Promise<QuotaResponse> {
  const ctx = memCtx();
  if (usage.length) ctx.repo.usage.set(DAY, usage);
  const q = await getQuota(ctx);
  expect(quotaResponseSchema.parse(q)).toEqual(q);
  expect(q.date).toBe('2026-10-28');
  return q;
}

function pick(q: QuotaResponse, key: string) {
  const row = q.items.find((i) => i.key === key);
  if (!row) throw new Error(`missing ${key}`);
  return row;
}

describe('AC-16-6 warn80', () => {
  it('AC-16-6 六项默认上限的 80% 阈值', async () => {
    expect(threshold(50)).toBe(40);
    expect(threshold(30)).toBe(24);
    expect(threshold(10)).toBe(8);
    expect(threshold(5)).toBe(4);
    expect(threshold(3)).toBe(2);
    const limits = await memCtx().repo.getQuotaLimits(UID);
    expect(limits).toMatchObject(LIMITS);
    expect(Object.keys(LIMITS).sort()).toEqual([...QUOTA_KEYS].sort());
  });

  it.each(boundary)('$name', async (row) => {
    expect(row.remaining).toBeGreaterThanOrEqual(0);
    expect(row.warn80).toBe(expectWarn(row.used, row.limit));
    if (row.remaining > 0) {
      expect(row.warn80).toBe(row.used >= threshold(row.limit));
    } else {
      expect(row.warn80).toBe(true);
    }
    const q = await load([{ key: row.key, used: row.used, reserved: 0 }]);
    expect(pick(q, row.key)).toEqual({
      key: row.key,
      used: row.used,
      reserved: 0,
      limit: row.limit,
      remaining: row.remaining,
      warn80: row.warn80,
    });
    for (const other of q.items) {
      if (other.key !== row.key) expect(other.warn80).toBe(false);
    }
  });

  it('AC-16-6 ppt_daily 上限 3 第 2 次成功后 warn80 为 true', async () => {
    expect(LIMITS.ppt_daily).toBe(3);
    expect(threshold(3)).toBe(2);
    const q = await load([{ key: 'ppt_daily', used: 2, reserved: 0 }]);
    expect(pick(q, 'ppt_daily')).toEqual({
      key: 'ppt_daily',
      used: 2,
      reserved: 0,
      limit: 3,
      remaining: 1,
      warn80: true,
    });
  });

  it('AC-16-6 同一上海日 quota_warn 记录只保留一条，warn80 按合同', async () => {
    const ctx = memCtx();
    expect(shanghaiDate(ctx.clock.now())).toBe('2026-10-28');
    ctx.repo.usage.set(
      DAY,
      QUOTA_KEYS.map((key) => ({
        key,
        used: threshold(LIMITS[key]) - 1,
        reserved: 0,
      })),
    );
    ctx.repo.warns.set(DAY, [...QUOTA_KEYS]);
    const eventsBefore = ctx.repo.events.length;

    const first = await getQuota(ctx);
    const later = memCtx(ctx.repo);
    later.clock = { now: () => new Date('2026-10-28T07:00:00Z') };
    const second = await getQuota(later);

    expect(second.date).toBe('2026-10-28');
    expect(ctx.repo.warns.get(DAY)).toEqual([...QUOTA_KEYS]);
    expect(new Set(ctx.repo.warns.get(DAY)).size).toBe(QUOTA_KEYS.length);
    expect(ctx.repo.events.length).toBe(eventsBefore);
    for (const key of QUOTA_KEYS) {
      const limit = LIMITS[key];
      const used = threshold(limit) - 1;
      expect(expectWarn(used, limit)).toBe(false);
      expect(pick(first, key)).toMatchObject({
        used,
        reserved: 0,
        limit,
        remaining: limit - used,
        warn80: true,
      });
      expect(pick(second, key).warn80).toBe(true);
    }

    const atLine = memCtx();
    atLine.repo.usage.set(
      DAY,
      QUOTA_KEYS.map((key) => ({ key, used: threshold(LIMITS[key]), reserved: 0 })),
    );
    const crossed = await getQuota(atLine);
    const crossedAgain = await getQuota(atLine);
    for (const key of QUOTA_KEYS) {
      const limit = LIMITS[key];
      const used = threshold(limit);
      expect(limit - used).toBeGreaterThan(0);
      expect(pick(crossed, key).warn80).toBe(true);
      expect(pick(crossedAgain, key).warn80).toBe(true);
    }

    const next = memCtx(ctx.repo);
    next.clock = { now: () => new Date('2026-10-28T16:00:00Z') };
    const tomorrow = await getQuota(next);
    expect(tomorrow.date).toBe('2026-10-29');
    expect(ctx.repo.warns.get(DAY)).toEqual([...QUOTA_KEYS]);
    expect(ctx.repo.warns.has(`${UID}:2026-10-29`)).toBe(false);
    for (const key of QUOTA_KEYS) expect(pick(tomorrow, key).warn80).toBe(false);
  });

  it('AC-16-6 跨过 80% 的 quota_warn 在结算写入一条，getQuota 不写且同日不重复', async () => {
    const ctx = memCtx();
    ctx.repo.usage.set(
      DAY,
      QUOTA_KEYS.map((key) => ({
        key,
        used: threshold(LIMITS[key]) - 1,
        reserved: 1,
      })),
    );
    const eventsBefore = ctx.repo.events.length;
    await getQuota(ctx);
    await getQuota(ctx);
    expect([...(ctx.repo.warns.get(DAY) ?? [])]).toEqual([]);
    expect(ctx.repo.events.length).toBe(eventsBefore);
    expect(ctx.repo.events.filter((e) => e.name === 'quota_warn')).toEqual([]);

    for (const key of QUOTA_KEYS) {
      const settled = await ctx.repo.settleQuota(UID, key, '2026-10-28', LIMITS[key]);
      expect(settled.warn80).toBe(true);
    }
    expect([...(ctx.repo.warns.get(DAY) ?? [])].sort()).toEqual([...QUOTA_KEYS].sort());

    for (const key of QUOTA_KEYS) {
      expect((await ctx.repo.settleQuota(UID, key, '2026-10-28', LIMITS[key])).warn80).toBe(
        false,
      );
    }
    expect([...(ctx.repo.warns.get(DAY) ?? [])].sort()).toEqual([...QUOTA_KEYS].sort());
    const shown = await getQuota(ctx);
    for (const key of QUOTA_KEYS) expect(pick(shown, key).warn80).toBe(true);
  });
});
