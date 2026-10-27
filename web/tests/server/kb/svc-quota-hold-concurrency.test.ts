/**
 * AC-G-15：holdQuota 在只剩 1 次（used = limit − 1）时两笔并发预扣只能成一笔。
 * 结算与释放之后 used 等于成功结算的次数。同一笔重复结算必须幂等。
 * 已发出的 warn80 在释放后不撤回。
 * 与 PRD v2.7 / openapi 不符的路径用 it.fails 锁住，不改产品代码。
 */
import { describe, expect, it } from 'vitest';
import { shanghaiDate } from '@/server/kb/clock';
import { HttpError } from '@/server/http/respond';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota, type QuotaKey } from '@/server/kb/services/quota-hold';
import { UID, err, memCtx } from './helpers';

const DAY = '2026-10-28';
const RESET_AT = '2026-10-28T16:00:00.000Z';
const LIMIT = 5;
const KEYS = ['qa_daily', 'organize_daily', 'ppt_daily'] as const satisfies readonly QuotaKey[];

type Mem = ReturnType<typeof memCtx>;

function ctxFor(key: QuotaKey, limit: number, used = 0, reserved = 0): Mem {
  const ctx = memCtx();
  expect(shanghaiDate(ctx.clock.now())).toBe(DAY);
  ctx.repo.quotaOverrides.set(UID, { [key]: limit });
  if (used !== 0 || reserved !== 0) {
    ctx.repo.usage.set(`${UID}:${DAY}`, [{ key, used, reserved }]);
  }
  return ctx;
}

function counts(ctx: Mem, key: QuotaKey) {
  const row = ctx.repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === key);
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function warnsOf(ctx: Mem) {
  return [...(ctx.repo.warns.get(`${UID}:${DAY}`) ?? [])];
}

function quotaError(reason: unknown) {
  expect(reason).toBeInstanceOf(HttpError);
  const error = reason as HttpError;
  return { code: error.code, status: error.status, details: error.details };
}

describe('AC-G-15 quota hold 并发、结算与 warn80', () => {
  it.each(KEYS)('AC-G-15 %s 已用到上限减 1 时两笔并发预扣只有一笔成功', async (key) => {
    const ctx = ctxFor(key, LIMIT, LIMIT - 1, 0);
    const [left, right] = await Promise.allSettled([holdQuota(ctx, key), holdQuota(ctx, key)]);
    const ok = [left, right].filter((item) => item.status === 'fulfilled');
    const bad = [left, right].filter((item) => item.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(counts(ctx, key)).toEqual({ used: LIMIT - 1, reserved: 1 });

    const rejected = bad[0];
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status !== 'rejected') throw new Error('expected one rejection');
    expect(quotaError(rejected.reason)).toEqual({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { key, limit: LIMIT, remaining: 0, reset_at: RESET_AT },
    });

    const winner = ok[0];
    expect(winner?.status).toBe('fulfilled');
    if (winner?.status !== 'fulfilled') throw new Error('expected one hold');
    const settled = await winner.value.settle();
    expect(counts(ctx, key)).toEqual({ used: LIMIT, reserved: 0 });
    expect(settled.remaining).toBe(0);
    expect(await err(holdQuota(ctx, key))).toEqual({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { key, limit: LIMIT, remaining: 0, reset_at: RESET_AT },
    });
    expect(counts(ctx, key)).toEqual({ used: LIMIT, reserved: 0 });
  });

  it('AC-G-15 一笔结算一笔释放后 used 只增加结算次数', async () => {
    for (const key of KEYS) {
      const ctx = ctxFor(key, LIMIT, 1, 0);
      const charge = await holdQuota(ctx, key);
      const drop = await holdQuota(ctx, key);
      expect(counts(ctx, key)).toEqual({ used: 1, reserved: 2 });

      const settled = await charge.settle();
      expect(settled.remaining).toBe(2);
      expect(settled.warn80).toBe(false);
      expect(counts(ctx, key)).toEqual({ used: 2, reserved: 1 });

      await drop.release();
      expect(counts(ctx, key)).toEqual({ used: 2, reserved: 0 });

      const again = await holdQuota(ctx, key);
      await again.settle();
      await again.release();
      expect(counts(ctx, key)).toEqual({ used: 3, reserved: 0 });

      const undone = await holdQuota(ctx, key);
      await undone.release();
      expect(counts(ctx, key)).toEqual({ used: 3, reserved: 0 });
    }
  });

  it.fails('AC-G-15: 同一笔预扣重复结算应幂等且 used 只加 1', async () => {
    // DEFECT: hold.settle 不看 done，每次都调用 settleQuota。第二次把 used 再加 1。
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, LIMIT, 0, 0);
    const hold = await holdQuota(ctx, key);
    const first = await hold.settle();
    const second = await hold.settle();
    expect(counts(ctx, key)).toEqual({ used: 1, reserved: 0 });
    expect(second).toEqual(first);
    expect(warnsOf(ctx)).toEqual([]);
  });

  it.fails('AC-G-15: 同一笔预扣并发结算两次应只记一次', async () => {
    // DEFECT: settle 在 await settleQuota 之后才把 done 设为 true，两笔并发都会入账。
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, LIMIT, 0, 0);
    const hold = await holdQuota(ctx, key);
    const [first, second] = await Promise.all([hold.settle(), hold.settle()]);
    expect(counts(ctx, key)).toEqual({ used: 1, reserved: 0 });
    expect(second.remaining).toBe(first.remaining);
    expect(first.remaining).toBe(LIMIT - 1);
  });

  it.fails('AC-G-15: 已释放的同一笔预扣再结算不应增加 used', async () => {
    // DEFECT: release 会把 done 设为 true，但 settle 不读 done，已释放的预扣仍会 used +1。
    const key: QuotaKey = 'organize_daily';
    const ctx = ctxFor(key, LIMIT, 1, 0);
    const hold = await holdQuota(ctx, key);
    await hold.release();
    expect(counts(ctx, key)).toEqual({ used: 1, reserved: 0 });
    await hold.settle();
    expect(counts(ctx, key)).toEqual({ used: 1, reserved: 0 });
  });

  it.fails('AC-G-15: 预留跨过 80% 后释放不撤回已发出的 warn80', async () => {
    // DEFECT: openapi getQuota.warn80：预留时 (used+reserved)/limit ≥ 80% 触发，释放后不撤回，
    // 以 quota_warn_log 按用户 + kind + 受理日去重。上限 5 已用 3 再预留 1 次已到线，
    // holdQuota 不写 warn 记录，release 把 reserved 减回后 getQuota.warn80 从 true 回到 false。
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, LIMIT, 3, 0);
    const hold = await holdQuota(ctx, key);
    const during = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(during).toMatchObject({
      used: 3,
      reserved: 1,
      limit: LIMIT,
      remaining: 1,
      warn80: true,
    });

    await hold.release();
    const after = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([key]);
    expect(after).toMatchObject({
      used: 3,
      reserved: 0,
      limit: LIMIT,
      remaining: 2,
      warn80: true,
    });
  });

  it('AC-G-15 结算发出的 warn80 在释放另一笔预扣后不撤回', async () => {
    const key: QuotaKey = 'ppt_daily';
    const ctx = ctxFor(key, LIMIT, 3, 0);
    const hold = await holdQuota(ctx, key);
    const settled = await hold.settle();
    expect(settled).toEqual({ remaining: 1, warn80: true });
    expect(counts(ctx, key)).toEqual({ used: 4, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([key]);

    await hold.release();
    const extra = await holdQuota(ctx, key);
    await extra.release();
    expect(counts(ctx, key)).toEqual({ used: 4, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([key]);

    const row = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(row).toMatchObject({
      key,
      used: 4,
      reserved: 0,
      limit: LIMIT,
      remaining: 1,
      warn80: true,
    });
    const again = await getQuota(ctx);
    expect(again.items.find((item) => item.key === key)?.warn80).toBe(true);
    expect(warnsOf(ctx)).toEqual([key]);
  });
});
