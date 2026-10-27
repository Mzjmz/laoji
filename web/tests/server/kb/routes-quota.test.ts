/**
 * AC-15-3（数据）与 AC-16-10（路由合同）。
 * GET /quota 对齐 openapi getQuota。预留中的字段名是 reserved（任务里的 held）。
 * 提示文案只用附录 F 已有的 quota.warn80 / quota.exhausted；响应里是 warn80 与 remaining。
 * 不重复服务层结算，不测第 3 个并发受理的 429。
 */
import { describe, expect, it } from 'vitest';
import * as quotaR from '@/app/api/v1/quota/route';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();

/** helpers.clock = 2026-10-28T02:00:00Z，上海日是这一天。 */
const DATE = '2026-10-28';
/** 该上海日的次日 0 点（北京时间 2026-10-29 00:00:00）。 */
const RESET_AT = '2026-10-28T16:00:00.000Z';

const KINDS = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
] as const;

type Kind = (typeof KINDS)[number];

type QuotaItem = {
  key: Kind;
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
  warn80: boolean;
};

const LIMITS: Record<Kind, number> = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
};

function seed(rows: { key: Kind; used: number; reserved: number }[]) {
  st.repo.usage.set(`${UID}:${DATE}`, rows);
}

function readQuota(body: Record<string, unknown> | null) {
  expect(body).not.toBeNull();
  expect(typeof body?.date).toBe('string');
  expect(typeof body?.reset_at).toBe('string');
  expect(Array.isArray(body?.items)).toBe(true);
  return {
    date: body?.date as string,
    resetAt: body?.reset_at as string,
    items: body?.items as QuotaItem[],
  };
}

/** reset_at 是配额日的次日北京时间 0 点。 */
function expectBeijingMidnight(resetAt: string, quotaDate: string) {
  const ms = Date.parse(resetAt);
  expect(Number.isNaN(ms)).toBe(false);
  const beijing = new Date(ms + 8 * 3600 * 1000);
  expect(beijing.getUTCHours()).toBe(0);
  expect(beijing.getUTCMinutes()).toBe(0);
  expect(beijing.getUTCSeconds()).toBe(0);
  expect(beijing.getUTCMilliseconds()).toBe(0);
  const month = String(beijing.getUTCMonth() + 1).padStart(2, '0');
  const day = String(beijing.getUTCDate()).padStart(2, '0');
  const resetDate = `${beijing.getUTCFullYear()}-${month}-${day}`;
  const next = new Date(Date.parse(`${quotaDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  expect(resetDate).toBe(next);
}

function item(key: Kind, used: number, reserved: number, warn80: boolean): QuotaItem {
  const limit = LIMITS[key];
  return {
    key,
    used,
    reserved,
    limit,
    remaining: Math.max(0, limit - (used + reserved)),
    warn80,
  };
}

describe('GET /quota', () => {
  it('AC-15-3 GET /quota 六项均含 limit、used、reserved、remaining，reset_at 为北京时间 0 点', async () => {
    seed([
      { key: 'qa_daily', used: 12, reserved: 3 },
      { key: 'organize_daily', used: 6, reserved: 2 },
      { key: 'jobprep_daily', used: 2, reserved: 1 },
      { key: 'questions_daily', used: 1, reserved: 1 },
      { key: 'ppt_daily', used: 0, reserved: 1 },
      { key: 'export_daily', used: 1, reserved: 1 },
    ]);
    const r = await call(quotaR.GET, 'GET');
    expect(r.status).toBe(200);
    const q = readQuota(r.body);
    expect(q.date).toBe(DATE);
    expect(q.resetAt).toBe(RESET_AT);
    expectBeijingMidnight(q.resetAt, DATE);
    expect(q.items.map((row) => row.key)).toEqual([...KINDS]);
    const expected = [
      item('qa_daily', 12, 3, false),
      item('organize_daily', 6, 2, false),
      item('jobprep_daily', 2, 1, false),
      item('questions_daily', 1, 1, false),
      item('ppt_daily', 0, 1, false),
      item('export_daily', 1, 1, false),
    ];
    expect(q.items).toEqual(expected);
    for (const row of q.items) {
      expect(row).toHaveProperty('limit');
      expect(row).toHaveProperty('used');
      expect(row).toHaveProperty('reserved');
      expect(row).toHaveProperty('remaining');
      expect(row).toHaveProperty('warn80');
      expect(row.remaining).toBe(row.limit - (row.used + row.reserved));
    }
  });

  it('AC-16-10 jobprep 已结算 7、预留 1、上限 10 时 GET /quota 剩余为 2', async () => {
    seed([{ key: 'jobprep_daily', used: 7, reserved: 1 }]);
    const r = await call(quotaR.GET, 'GET');
    expect(r.status).toBe(200);
    const q = readQuota(r.body);
    expect(q.date).toBe(DATE);
    expect(q.resetAt).toBe(RESET_AT);
    expectBeijingMidnight(q.resetAt, DATE);
    expect(q.items).toEqual([
      item('qa_daily', 0, 0, false),
      item('organize_daily', 0, 0, false),
      item('jobprep_daily', 7, 1, false),
      item('questions_daily', 0, 0, false),
      item('ppt_daily', 0, 0, false),
      item('export_daily', 0, 0, false),
    ]);
    const job = q.items.find((row) => row.key === 'jobprep_daily');
    // v2.7.7：warn80 只看已结算 used。7 < max(1, floor(10*0.8))=8，预留 1 不触发。
    expect(job).toMatchObject({ used: 7, reserved: 1, limit: 10, remaining: 2, warn80: false });
    expect(job?.remaining).toBe(10 - (7 + 1));
  });
});
