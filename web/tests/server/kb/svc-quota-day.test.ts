/**
 * AC-16-3：跨过 Asia/Shanghai 0 点后查看用量，各项已用归零。
 * 15:59:59Z 仍是当天；16:00:00Z 起归零。UTC 00:00 不归零。
 * 预留留在受理日，不计入下一日的 used / reserved。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QUOTA_KEYS,
  getQuota,
  quotaResponseSchema,
  type QuotaResponse,
} from '@/server/kb/services/quota';
import { UID, memCtx } from './helpers';

const BEFORE_SH = '2026-10-23T15:59:59.000Z';
const AT_SH = '2026-10-23T16:00:00.000Z';
const AFTER_SH = '2026-10-23T16:00:01.000Z';
const BEFORE_UTC = '2026-10-23T23:59:59.000Z';
const AT_UTC = '2026-10-24T00:00:00.000Z';

const LIMITS = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
} as const;

type QuotaKey = (typeof QUOTA_KEYS)[number];
type Count = { key: QuotaKey; used: number; reserved: number };

/** 六项都有已用。预留只出现在 jobprep_daily / questions_daily。 */
const LEDGER: Count[] = [
  { key: 'qa_daily', used: 40, reserved: 0 },
  { key: 'organize_daily', used: 24, reserved: 0 },
  { key: 'jobprep_daily', used: 7, reserved: 1 },
  { key: 'questions_daily', used: 3, reserved: 1 },
  { key: 'ppt_daily', used: 2, reserved: 0 },
  { key: 'export_daily', used: 4, reserved: 0 },
];

const HOLDS: Count[] = [
  { key: 'qa_daily', used: 11, reserved: 0 },
  { key: 'organize_daily', used: 6, reserved: 0 },
  { key: 'jobprep_daily', used: 7, reserved: 1 },
  { key: 'questions_daily', used: 2, reserved: 2 },
  { key: 'ppt_daily', used: 1, reserved: 0 },
  { key: 'export_daily', used: 1, reserved: 0 },
];

function zeroCounts(): Count[] {
  return QUOTA_KEYS.map((key) => ({ key, used: 0, reserved: 0 }));
}

function clockCtx(iso: string, repo?: ReturnType<typeof memCtx>['repo']) {
  vi.setSystemTime(new Date(iso));
  const ctx = memCtx(repo);
  ctx.clock = { now: () => new Date() };
  return ctx;
}

function seed(repo: ReturnType<typeof memCtx>['repo'], date: string, rows: Count[]) {
  repo.usage.set(
    `${UID}:${date}`,
    rows.map((row) => ({ key: row.key, used: row.used, reserved: row.reserved })),
  );
}

async function view(repo: ReturnType<typeof memCtx>['repo'], iso: string): Promise<QuotaResponse> {
  const ctx = clockCtx(iso, repo);
  expect(ctx.clock.now().toISOString()).toBe(iso);
  const q = await getQuota(ctx);
  expect(quotaResponseSchema.parse(q)).toEqual(q);
  expect(q.items.map((item) => item.key)).toEqual([...QUOTA_KEYS]);
  return q;
}

function expectCounts(q: QuotaResponse, date: string, resetAt: string, rows: Count[]) {
  expect(q.date).toBe(date);
  expect(q.reset_at).toBe(resetAt);
  expect(rows.map((row) => row.key)).toEqual([...QUOTA_KEYS]);
  for (const row of rows) {
    const limit = LIMITS[row.key];
    expect(row.used + row.reserved).toBeLessThanOrEqual(limit);
    expect(q.items.find((item) => item.key === row.key)).toMatchObject({
      key: row.key,
      used: row.used,
      reserved: row.reserved,
      limit,
      remaining: limit - row.used - row.reserved,
    });
  }
}

describe('AC-16-3 上海 0 点用量归零', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('AC-16-3 上海 0 点前 1 秒（UTC 15:59:59）六项已用不归零', async () => {
    const repo = memCtx().repo;
    seed(repo, '2026-10-23', LEDGER);
    const limits = await repo.getQuotaLimits(UID);
    expect(limits).toMatchObject(LIMITS);

    const q = await view(repo, BEFORE_SH);
    expectCounts(q, '2026-10-23', '2026-10-23T16:00:00.000Z', LEDGER);
    for (const row of LEDGER) {
      expect(q.items.find((item) => item.key === row.key)?.used).toBeGreaterThan(0);
    }
  });

  it('AC-16-3 跨过上海 0 点（UTC 16:00:00）查看用量六项已用归零', async () => {
    const repo = memCtx().repo;
    seed(repo, '2026-10-23', LEDGER);

    const before = await view(repo, BEFORE_SH);
    expectCounts(before, '2026-10-23', '2026-10-23T16:00:00.000Z', LEDGER);

    const at = await view(repo, AT_SH);
    expectCounts(at, '2026-10-24', '2026-10-24T16:00:00.000Z', zeroCounts());

    const after = await view(repo, AFTER_SH);
    expectCounts(after, '2026-10-24', '2026-10-24T16:00:00.000Z', zeroCounts());

    expect(repo.usage.get(`${UID}:2026-10-23`)).toEqual(LEDGER);
    expect(repo.usage.has(`${UID}:2026-10-24`)).toBe(false);
  });

  it('AC-16-3 UTC 00:00 不重置上海日已用次数', async () => {
    const repo = memCtx().repo;
    seed(repo, '2026-10-24', LEDGER);
    const decoy = QUOTA_KEYS.map((key) => ({ key, used: 9, reserved: 9 }));
    seed(repo, '2026-10-23', decoy);

    const before = await view(repo, BEFORE_UTC);
    expectCounts(before, '2026-10-24', '2026-10-24T16:00:00.000Z', LEDGER);

    const at = await view(repo, AT_UTC);
    expectCounts(at, '2026-10-24', '2026-10-24T16:00:00.000Z', LEDGER);
    expect(at.items.map((item) => [item.used, item.reserved])).toEqual(
      before.items.map((item) => [item.used, item.reserved]),
    );
    expect(repo.usage.get(`${UID}:2026-10-23`)).toEqual(decoy);
    expect(repo.usage.get(`${UID}:2026-10-24`)).toEqual(LEDGER);
  });

  it('AC-16-3 预留跨过上海 0 点后不计入新的一天', async () => {
    const repo = memCtx().repo;
    seed(repo, '2026-10-23', HOLDS);

    const before = await view(repo, BEFORE_SH);
    expectCounts(before, '2026-10-23', '2026-10-23T16:00:00.000Z', HOLDS);
    expect(before.items.find((item) => item.key === 'jobprep_daily')).toMatchObject({
      used: 7,
      reserved: 1,
      remaining: 2,
    });
    expect(before.items.find((item) => item.key === 'questions_daily')).toMatchObject({
      used: 2,
      reserved: 2,
      remaining: 1,
    });

    const at = await view(repo, AT_SH);
    expectCounts(at, '2026-10-24', '2026-10-24T16:00:00.000Z', zeroCounts());
    for (const item of at.items) {
      expect(item.used).toBe(0);
      expect(item.reserved).toBe(0);
      expect(item.remaining).toBe(LIMITS[item.key]);
    }
    expect(repo.usage.get(`${UID}:2026-10-23`)).toEqual(HOLDS);
    expect(repo.usage.has(`${UID}:2026-10-24`)).toBe(false);
  });
});
