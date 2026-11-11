/**
 * AC-16-6、AC-08-5、AC-G-15（PRD v2.7.7）。
 * warn80 只在成功结算使 used 达到 max(1, floor(limit*0.8)) 时为 true。
 * 按用户 + kind + 上海日去重，不撤回。预留、挂起、释放、失败不写日志。
 * limit ≤ 0 不提醒。atWarnLine 不计 reserved。
 * 0015 把写入从 quota_reserve 挪到 quota_settle。openapi 2.3.8 写结算口径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota, type QuotaKey } from '@/server/kb/services/quota-hold';
import { OTHER, UID, err, memCtx } from './kb/helpers';

const DAY = '2026-10-28';
const SQL = path.resolve(__dirname, '../../../supabase/migrations/0015_warn80_on_settle.sql');
const DOWN = path.resolve(
  __dirname,
  '../../../supabase/migrations/down/0015_warn80_on_settle.down.sql',
);
const LEGACY = path.resolve(__dirname, '../../../supabase/migrations/0003_quota_lifecycle.sql');
const OPENAPI = path.resolve(__dirname, '../../../api/openapi.yaml');

type Mem = ReturnType<typeof memCtx>;

function ctxFor(key: QuotaKey, limit: number, used = 0, reserved = 0): Mem {
  const ctx = memCtx();
  ctx.repo.quotaOverrides.set(UID, { [key]: limit });
  if (used !== 0 || reserved !== 0) {
    ctx.repo.usage.set(`${UID}:${DAY}`, [{ key, used, reserved }]);
  }
  return ctx;
}

function counts(ctx: Mem, key: string) {
  const row = ctx.repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === key);
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function warnsOf(ctx: Mem, userId = UID, date = DAY) {
  return [...(ctx.repo.warns.get(`${userId}:${date}`) ?? [])];
}

function warnEvents(ctx: Mem) {
  return ctx.repo.events.filter((event) => event.name === 'quota_warn');
}

describe('AC-16-6 AC-08-5 AC-G-15 warn80 v2.7.7', () => {
  it('AC-16-6 AC-G-15 预留或挂起跨过 80% 尚未结算时 warn80 为 false 且无日志', async () => {
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, 5, 3, 0);
    const hold = await holdQuota(ctx, key);
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 1 });
    const during = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(during).toMatchObject({
      used: 3,
      reserved: 1,
      limit: 5,
      remaining: 1,
      warn80: false,
    });
    expect(warnsOf(ctx)).toEqual([]);
    expect(warnEvents(ctx)).toEqual([]);
    await hold.release();
  });

  it('AC-16-6 AC-G-15 释放或失败跨线预留后不写 warn80', async () => {
    const key: QuotaKey = 'organize_daily';
    const ctx = ctxFor(key, 5, 3, 0);
    const hold = await holdQuota(ctx, key);
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 1 });
    await hold.release();
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([]);
    const after = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(after).toMatchObject({
      used: 3,
      reserved: 0,
      limit: 5,
      remaining: 2,
      warn80: false,
    });
    expect(warnEvents(ctx)).toEqual([]);
  });

  it('AC-16-6 AC-G-15 成功结算跨过 80% 只提示一次，不重复也不撤回', async () => {
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, 5, 3, 0);
    const first = await (await holdQuota(ctx, key)).settle();
    expect(first).toEqual({ remaining: 1, warn80: true });
    expect(counts(ctx, key)).toEqual({ used: 4, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([key]);

    const second = await (await holdQuota(ctx, key)).settle();
    expect(second).toEqual({ remaining: 0, warn80: false });
    expect(warnsOf(ctx)).toEqual([key]);

    ctx.repo.quotaOverrides.set(UID, { qa_daily: 5, organize_daily: 5 });
    const rows = ctx.repo.usage.get(`${UID}:${DAY}`);
    rows?.push({ key: 'organize_daily', used: 3, reserved: 0 });
    const organized = await (await holdQuota(ctx, 'organize_daily')).settle();
    expect(organized).toEqual({ remaining: 1, warn80: true });
    expect(warnsOf(ctx)).toEqual([key, 'organize_daily']);
    const organizedAgain = await (await holdQuota(ctx, 'organize_daily')).settle();
    expect(organizedAgain.warn80).toBe(false);
    expect(warnsOf(ctx)).toEqual([key, 'organize_daily']);

    const other = memCtx(ctx.repo, OTHER);
    other.repo.quotaOverrides.set(OTHER, { qa_daily: 5 });
    other.repo.usage.set(`${OTHER}:${DAY}`, [{ key, used: 3, reserved: 0 }]);
    expect((await (await holdQuota(other, key)).settle()).warn80).toBe(true);
    expect(warnsOf(other, OTHER)).toEqual([key]);
    expect(warnsOf(ctx)).toEqual([key, 'organize_daily']);

    const qa = ctx.repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === key);
    if (!qa) throw new Error('missing qa usage');
    qa.used = 0;
    expect((await getQuota(ctx)).items.find((item) => item.key === key)).toMatchObject({
      used: 0,
      warn80: true,
    });
    expect(warnsOf(ctx)).toEqual([key, 'organize_daily']);

    const next = memCtx(ctx.repo);
    next.clock = { now: () => new Date('2026-10-28T16:00:00Z') };
    next.repo.quotaOverrides.set(UID, { qa_daily: 1 });
    expect((await (await holdQuota(next, key)).settle()).warn80).toBe(true);
    expect(warnsOf(next, UID, '2026-10-29')).toEqual([key]);
    expect(warnsOf(ctx)).toEqual([key, 'organize_daily']);
    expect(warnEvents(ctx).map((event) => ({ user: event.user_id, props: event.props }))).toEqual([
      { user: UID, props: { key: 'qa_daily', used: 4, limit: 5 } },
      { user: UID, props: { key: 'organize_daily', used: 4, limit: 5 } },
      { user: OTHER, props: { key: 'qa_daily', used: 4, limit: 5 } },
      { user: UID, props: { key: 'qa_daily', used: 1, limit: 1 } },
    ]);
  });

  it('AC-08-5 第 40 次成功结算提示一次，当天不重复且不撤回', async () => {
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, 50, 39, 0);
    const first = await (await holdQuota(ctx, key)).settle();
    expect(first).toEqual({ remaining: 10, warn80: true });
    expect(warnsOf(ctx)).toEqual([key]);
    const second = await (await holdQuota(ctx, key)).settle();
    expect(second).toEqual({ remaining: 9, warn80: false });
    expect(warnsOf(ctx)).toEqual([key]);
    expect((await getQuota(ctx)).items.find((item) => item.key === key)).toMatchObject({
      used: 41,
      reserved: 0,
      limit: 50,
      remaining: 9,
      warn80: true,
    });
  });

  it('AC-16-6 ppt_daily=3 第 2 次结算提醒，limit<=0 不提醒', async () => {
    const ctx = memCtx();
    expect((await ctx.repo.getQuotaLimits(UID)).ppt_daily).toBe(3);
    const uses: { n: number; warn80: boolean; remaining: number }[] = [];
    for (let n = 1; n <= 3; n++) {
      const settled = await (await holdQuota(ctx, 'ppt_daily')).settle();
      uses.push({ n, warn80: settled.warn80, remaining: settled.remaining });
    }
    expect(uses).toEqual([
      { n: 1, warn80: false, remaining: 2 },
      { n: 2, warn80: true, remaining: 1 },
      { n: 3, warn80: false, remaining: 0 },
    ]);
    expect(warnsOf(ctx)).toEqual(['ppt_daily']);
    expect((await getQuota(ctx)).items.find((item) => item.key === 'ppt_daily')).toMatchObject({
      used: 3,
      reserved: 0,
      limit: 3,
      remaining: 0,
      warn80: true,
    });

    const quiet = memCtx();
    quiet.repo.quotaOverrides.set(UID, { ppt_daily: 0, organize_daily: -1 });
    quiet.repo.usage.set(`${UID}:${DAY}`, [
      { key: 'ppt_daily', used: 3, reserved: 3 },
      { key: 'organize_daily', used: 3, reserved: 3 },
    ]);
    const q = await getQuota(quiet);
    expect(q.items.find((item) => item.key === 'ppt_daily')).toMatchObject({
      limit: 0,
      used: 3,
      reserved: 3,
      warn80: false,
    });
    expect(q.items.find((item) => item.key === 'organize_daily')).toMatchObject({
      limit: -1,
      used: 3,
      reserved: 3,
      warn80: false,
    });
    expect(await err(holdQuota(quiet, 'ppt_daily'))).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
    });
    expect(await err(holdQuota(quiet, 'organize_daily'))).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      status: 429,
    });
    expect(warnsOf(quiet)).toEqual([]);
  });

  it('AC-G-15 并发预留跨过 80% 不写 warn80', async () => {
    const key: QuotaKey = 'qa_daily';
    const ctx = ctxFor(key, 5, 3, 0);
    const [left, right] = await Promise.all([holdQuota(ctx, key), holdQuota(ctx, key)]);
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 2 });
    const during = (await getQuota(ctx)).items.find((item) => item.key === key);
    expect(during).toMatchObject({
      used: 3,
      reserved: 2,
      limit: 5,
      remaining: 0,
      warn80: false,
    });
    expect(warnsOf(ctx)).toEqual([]);
    await left.release();
    await right.release();
    expect(counts(ctx, key)).toEqual({ used: 3, reserved: 0 });
    expect(warnsOf(ctx)).toEqual([]);
    expect((await getQuota(ctx)).items.find((item) => item.key === key)?.warn80).toBe(false);
    expect(warnEvents(ctx)).toEqual([]);
  });

  it('AC-16-6 0015 quota_reserve 不写 quota_warn_log，quota_settle 在结算时写', () => {
    const sql = fs.readFileSync(SQL, 'utf8');
    const start = sql.indexOf('function quota_reserve');
    const end = sql.indexOf('function quota_settle', start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const fn = sql.slice(start, end);
    expect(fn.includes('quota_warn_log')).toBe(false);
    expect(fn.includes('(v_cnt + 1) * 10 >= v_limit * 8')).toBe(false);
    const settle = sql.slice(end);
    expect(settle.includes('quota_warn_log')).toBe(true);
    expect(settle.includes('v_limit <= 0')).toBe(true);
    expect(settle.includes('greatest(1, floor(v_limit * 0.8)')).toBe(true);

    const legacy = fs.readFileSync(LEGACY, 'utf8');
    const legacyStart = legacy.indexOf('create or replace function quota_settle');
    const legacyEnd = legacy.indexOf('create or replace function quota_release', legacyStart + 1);
    const legacySettle = legacy.slice(legacyStart, legacyEnd).trim();
    const down = fs.readFileSync(DOWN, 'utf8');
    expect(down.includes(legacySettle)).toBe(true);
    const downReserveEnd = down.indexOf('create or replace function quota_settle');
    expect(downReserveEnd).toBeGreaterThan(0);
    expect(down.slice(0, downReserveEnd).includes('quota_warn_log')).toBe(true);
    expect(down.slice(0, downReserveEnd).includes('export_daily')).toBe(true);
  });

  it('AC-16-6 openapi getQuota.warn80 不写预留时 (settled+reserved) 触发', () => {
    const spec = fs.readFileSync(OPENAPI, 'utf8');
    expect(spec.includes('预留时 (settled+reserved)/limit ≥80% 触发')).toBe(false);
    expect(spec).toMatch(/version: 2\.3\.15/);
    expect(spec).toMatch(/2\.3\.8 2026-10-28: getQuota\.warn80/);
  });
});
