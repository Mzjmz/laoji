/**
 * AC-16-6、AC-08-5：上限 1..5 时，哪一次结算把一次性 warn80 设为 true。
 * 不重复 svc-quota-warn80.test.ts（Q7-03）对六项默认上限的 GET /quota 边界扫描。
 *
 * 裁定：ppt_daily 默认 3，第 2 次成功结算发出 warn80，剩余 1。
 * limit=1 与 limit=2 的期望只锁当前 holdQuota → settle 行为，不是另写的产品规则。
 * 发出指 settle 的返回值。GET /quota 的 warn80 是同日粘性标记，用尽后仍为 true。
 */
import { describe, expect, it } from 'vitest';
import { shanghaiDate } from '@/server/kb/clock';
import { HttpError } from '@/server/http/respond';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota, type QuotaKey } from '@/server/kb/services/quota-hold';
import { UID, memCtx } from './helpers';

const DAY = '2026-10-28';

/**
 * 当前实现：第 n 次 n >= max(1, floor(limit * 0.8)) 且当日首次，settle.warn80 为 true。
 * trace：成功结算里 W=本次发出，.=本次不发出，末尾 x=再受理被拒。
 * recordOnly：只记录现状。
 */
const FLOOR = [
  { limit: 1, emitUse: 1, remaining: 0, withExhausted: true, trace: 'Wx', recordOnly: true },
  { limit: 2, emitUse: 1, remaining: 1, withExhausted: false, trace: 'W.x', recordOnly: true },
  { limit: 3, emitUse: 2, remaining: 1, withExhausted: false, trace: '.W.x', recordOnly: false },
  { limit: 4, emitUse: 3, remaining: 1, withExhausted: false, trace: '..W.x', recordOnly: false },
  { limit: 5, emitUse: 4, remaining: 1, withExhausted: false, trace: '...W.x', recordOnly: false },
] as const;

type Floor = (typeof FLOOR)[number];

const KEYS = ['qa_daily', 'organize_daily', 'ppt_daily'] as const satisfies readonly QuotaKey[];

function caseName(key: QuotaKey, row: Floor): string {
  const ac = 'AC-16-6 AC-08-5';
  if (row.limit === 1) {
    return `${ac} ${key} limit=1 现状：第 1 次发出 warn80，且与用尽同一次`;
  }
  if (row.limit === 2) {
    return `${ac} ${key} limit=2 现状：第 1 次发出 warn80，剩余 1，不与用尽同一次`;
  }
  return `${ac} ${key} limit=${row.limit} 第 ${row.emitUse} 次结算发出 warn80，剩余 ${row.remaining}`;
}

const cases = KEYS.flatMap((key) =>
  FLOOR.map((row) => ({ key, ...row, name: caseName(key, row) })),
);

type Use = { n: number; warn80: boolean; remaining: number };

/** 连续结算到上限，再多受理一次。trace 含这次拒绝。 */
async function walk(key: QuotaKey, limit: number): Promise<{ uses: Use[]; trace: string }> {
  const ctx = memCtx();
  ctx.repo.quotaOverrides.set(UID, { [key]: limit });
  expect((await ctx.repo.getQuotaLimits(UID))[key]).toBe(limit);
  expect(shanghaiDate(ctx.clock.now())).toBe(DAY);
  const logKey = `${UID}:${DAY}`;
  const uses: Use[] = [];
  let trace = '';
  for (let n = 1; n <= limit; n++) {
    const before = [...(ctx.repo.warns.get(logKey) ?? [])];
    const hold = await holdQuota(ctx, key);
    const settled = await hold.settle();
    const after = ctx.repo.warns.get(logKey) ?? [];
    expect(settled.remaining).toBe(limit - n);
    expect(settled.warn80).toBe(!before.includes(key) && after.includes(key));
    expect(after.filter((k) => k === key)).toHaveLength(
      before.includes(key) || settled.warn80 ? 1 : 0,
    );
    const q = await getQuota(ctx);
    const item = q.items.find((i) => i.key === key);
    expect(item).toMatchObject({
      key,
      used: n,
      reserved: 0,
      limit,
      remaining: settled.remaining,
      warn80: after.includes(key),
    });
    for (const other of q.items) {
      if (other.key !== key) expect(other.warn80).toBe(false);
    }
    uses.push({ n, warn80: settled.warn80, remaining: settled.remaining });
    trace += settled.warn80 ? 'W' : '.';
  }
  let denied: unknown;
  try {
    await holdQuota(ctx, key);
    denied = null;
  } catch (e) {
    denied = e;
  }
  expect(denied).toBeInstanceOf(HttpError);
  if (!(denied instanceof HttpError)) throw new Error('expected HttpError');
  expect(denied.code).toBe('QUOTA_EXCEEDED');
  expect(denied.status).toBe(429);
  expect(denied.details).toMatchObject({ key, limit, remaining: 0 });
  expect(ctx.repo.warns.get(logKey)).toEqual([key]);
  return { uses, trace: `${trace}x` };
}

describe('AC-16-6 AC-08-5 warn80 小上限', () => {
  it('AC-16-6 ppt_daily=3 裁定：第 2 次成功后发出 warn80，剩余 1', async () => {
    const ctx = memCtx();
    expect(ctx.repo.quotaOverrides.has(UID)).toBe(false);
    expect((await ctx.repo.getQuotaLimits(UID)).ppt_daily).toBe(3);
    const uses: Use[] = [];
    for (let n = 1; n <= 3; n++) {
      const hold = await holdQuota(ctx, 'ppt_daily');
      const settled = await hold.settle();
      uses.push({ n, warn80: settled.warn80, remaining: settled.remaining });
    }
    expect(uses).toEqual([
      { n: 1, warn80: false, remaining: 2 },
      { n: 2, warn80: true, remaining: 1 },
      { n: 3, warn80: false, remaining: 0 },
    ]);
    expect(uses.filter((u) => u.warn80)).toEqual([{ n: 2, warn80: true, remaining: 1 }]);
    expect(uses[1]?.remaining === 0).toBe(false);
    const q = await getQuota(ctx);
    expect(q.items.find((i) => i.key === 'ppt_daily')).toMatchObject({
      used: 3,
      reserved: 0,
      limit: 3,
      remaining: 0,
      warn80: true,
    });
  });

  it.each(cases)('$name', async (row) => {
    expect(row.recordOnly).toBe(row.limit <= 2);
    const { uses, trace } = await walk(row.key, row.limit);
    expect(trace).toBe(row.trace);
    expect(uses.filter((u) => u.warn80)).toEqual([
      { n: row.emitUse, warn80: true, remaining: row.remaining },
    ]);
    const emitted = uses[row.emitUse - 1];
    expect(emitted?.warn80).toBe(true);
    expect(emitted?.remaining === 0).toBe(row.withExhausted);
    if (row.limit === 1) {
      expect(uses).toEqual([{ n: 1, warn80: true, remaining: 0 }]);
      expect(row.withExhausted).toBe(true);
    }
    if (row.limit === 2) {
      expect(uses).toEqual([
        { n: 1, warn80: true, remaining: 1 },
        { n: 2, warn80: false, remaining: 0 },
      ]);
      expect(row.withExhausted).toBe(false);
    }
    if (row.limit === 3 && row.key === 'ppt_daily') {
      expect(row.emitUse).toBe(2);
      expect(row.remaining).toBe(1);
      expect(row.withExhausted).toBe(false);
    }
  });
});
