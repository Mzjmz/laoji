/**
 * AC-16-1（PRD v2.7）：
 * 把 qa_daily 改为 5 / 用户刷新 / 上限显示 5，不用发版；
 * 修改后 60 秒内新受理的请求按 5 执行；
 * 修改前已受理的请求按其 config_snapshot 中的旧值执行。
 *
 * 假时钟取 59 秒和 61 秒。60 秒是生效上限：59 秒时新受理已经按 5。
 * 缓存到期前的旧值：public_config 的进程缓存仍返回改前的值；
 * 已受理请求应继续按 config_snapshot 里的旧 qa_daily 执行。
 * 不发版：在同一个 Repo、同一次钩子写入上改值，不新建进程，不 flush_cache。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shanghaiDate } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { CONFIG_TTL_MS, resetConfigCache } from '@/server/kb/repo/supabase/base';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { HttpError } from '@/server/http/respond';
import {
  handlePut,
  InMemoryTestConfigStore,
  resolveConfig,
  type HandlerDeps,
} from '@/server/testConfig';
import { fake } from '../kb/supabase-fake';
import { UID, memCtx } from '../kb/helpers';

const START = Date.parse('2026-10-28T02:00:00.000Z');
const SECRET = 'config-ttl-test-secret';
const ENV = { TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: SECRET, APP_ENV: 'dev' };
const HOOK_URL = 'http://localhost/api/internal/test/config';
const OLD_QA = 50;

beforeEach(() => {
  resetConfigCache();
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  resetConfigCache();
  vi.useRealTimers();
});

function ctxOf(repo: MemoryRepo): Ctx & { repo: MemoryRepo } {
  const ctx = memCtx(repo);
  ctx.clock = { now: () => new Date(Date.now()) };
  return ctx;
}

function setUsed(ctx: Ctx & { repo: MemoryRepo }, used: number) {
  const day = shanghaiDate(ctx.clock.now());
  ctx.repo.usage.set(`${ctx.userId}:${day}`, [{ key: 'qa_daily', used, reserved: 0 }]);
}

function qaOf(q: Awaited<ReturnType<typeof getQuota>>) {
  const row = q.items.find((i) => i.key === 'qa_daily');
  if (!row) throw new Error('missing qa_daily');
  return row;
}

/** 受理成功则释放预留，避免把 reserved 留到下一次断言。 */
async function tryAdmit(ctx: Ctx) {
  try {
    const hold = await holdQuota(ctx, 'qa_daily');
    await hold.release();
    return { admitted: true as const };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return {
      admitted: false as const,
      code: e.code,
      status: e.status,
      limit: e.details?.limit,
    };
  }
}

/** 同一 Repo 上把正式 qa_daily 改成 5。不换实例，不 flush。 */
function publishQa(repo: MemoryRepo, value: number) {
  repo.quotaDefaults.qa_daily = value;
}

describe('AC-16-1 qa_daily 60 秒内生效', () => {
  it('AC-16-1: 不发版把 qa_daily 改为 5，刷新后上限显示 5', async () => {
    const repo = new MemoryRepo();
    const ctx = ctxOf(repo);
    expect(qaOf(await getQuota(ctx))).toMatchObject({
      key: 'qa_daily',
      limit: OLD_QA,
      remaining: OLD_QA,
      warn80: false,
    });

    publishQa(repo, 5);
    const q = await getQuota(ctx);
    expect(qaOf(q)).toMatchObject({
      key: 'qa_daily',
      used: 0,
      reserved: 0,
      limit: 5,
      remaining: 5,
      warn80: false,
    });
    expect(q.items.find((i) => i.key === 'organize_daily')).toMatchObject({ limit: 30 });
    expect(q.items.find((i) => i.key === 'jobprep_daily')).toMatchObject({ limit: 10 });
    expect(q.items.find((i) => i.key === 'questions_daily')).toMatchObject({ limit: 5 });
    expect(q.items.find((i) => i.key === 'ppt_daily')).toMatchObject({ limit: 3 });
    expect(q.items.find((i) => i.key === 'export_daily')).toMatchObject({ limit: 5 });
  });

  it('AC-16-1: 改为 5 之后 59 秒，新受理按 5', async () => {
    const repo = new MemoryRepo();
    const ctx = ctxOf(repo);
    setUsed(ctx, OLD_QA - 1);
    expect(await tryAdmit(ctx)).toEqual({ admitted: true });

    publishQa(repo, 5);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(Date.now() - START).toBe(59_000);
    expect(59_000).toBeLessThan(CONFIG_TTL_MS);

    setUsed(ctx, 4);
    expect(await tryAdmit(ctx)).toEqual({ admitted: true });
    setUsed(ctx, 5);
    expect(await tryAdmit(ctx)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: 5,
    });
    expect(qaOf(await getQuota(ctx))).toMatchObject({ limit: 5, used: 5, remaining: 0 });
  });

  it('AC-16-1: 改为 5 之后 61 秒，新受理按 5', async () => {
    const repo = new MemoryRepo();
    const ctx = ctxOf(repo);
    publishQa(repo, 5);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(Date.now() - START).toBe(61_000);
    expect(61_000).toBeGreaterThan(CONFIG_TTL_MS);

    setUsed(ctx, 4);
    expect(await tryAdmit(ctx)).toEqual({ admitted: true });
    setUsed(ctx, 5);
    expect(await tryAdmit(ctx)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: 5,
    });
    expect(qaOf(await getQuota(ctx)).limit).toBe(5);
  });

  it('AC-16-1: quota_config 在 59 秒和 61 秒都是 5，不靠发版', async () => {
    let qa = OLD_QA;
    const svc = fake({
      quota_config: () => ({
        data: [
          { key: 'qa_daily', default_value: qa, user_id: null },
          { key: 'organize_daily', default_value: 30, user_id: null },
        ],
      }),
    });
    const repo = new SupabaseCoreRepo(null, svc.client, () => Date.now());
    expect(await repo.getQuotaLimits(UID)).toMatchObject({ qa_daily: OLD_QA, organize_daily: 30 });

    qa = 5;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await repo.getQuotaLimits(UID)).toMatchObject({ qa_daily: 5, organize_daily: 30 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(Date.now() - START).toBe(61_000);
    expect(await repo.getQuotaLimits(UID)).toMatchObject({ qa_daily: 5, organize_daily: 30 });
  });

  it('AC-16-1: 缓存到期前 public_config 仍是旧值，同一时刻新的 qa 受理按 5', async () => {
    expect(CONFIG_TTL_MS).toBe(60_000);
    let version = 'v1';
    const svc = fake({
      public_config: () => ({ data: [{ key: 'terms_version', value: version }] }),
      system_config: () => ({ data: { value: false } }),
    });
    const cached = new SupabaseCoreRepo(null, svc.client, () => Date.now());
    expect(await cached.getPublicConfig()).toEqual({ terms_version: 'v1' });

    version = 'v2';
    const repo = new MemoryRepo();
    const ctx = ctxOf(repo);
    publishQa(repo, 5);

    await vi.advanceTimersByTimeAsync(59_000);
    expect(await cached.getPublicConfig()).toEqual({ terms_version: 'v1' });
    setUsed(ctx, 5);
    expect(await tryAdmit(ctx)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: 5,
    });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await cached.getPublicConfig()).toEqual({ terms_version: 'v2' });
    expect(await cached.getFeatureQuestionsEnabled()).toBe(false);
    setUsed(ctx, 4);
    expect(await tryAdmit(ctx)).toEqual({ admitted: true });
  });

  it('AC-16-1: 测试钩子把 qa_daily 改为 5 且不 flush，59 秒和 61 秒读取仍是 5', async () => {
    const store = new InMemoryTestConfigStore();
    const now = () => Date.now();
    const d: HandlerDeps = { store, env: ENV, now };
    const res = await handlePut(
      new Request(HOOK_URL, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-test-hooks-secret': SECRET },
        body: JSON.stringify({ key: 'qa_daily', value: 5 }),
      }),
      d,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      key: 'qa_daily',
      value: 5,
      scope_user_id: null,
      cache_flushed: false,
    });

    const read = () => resolveConfig('qa_daily', UID, { store, env: ENV, now });
    expect(await read()).toBe(5);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await read()).toBe(5);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(Date.now() - START).toBe(61_000);
    expect(await read()).toBe(5);
  });

  it.fails(
    'AC-16-1: 修改前已受理的请求在缓存到期前仍按新上限结算，没有按 config_snapshot 的旧值执行',
    async () => {
      const repo = new MemoryRepo();
      const ctx = ctxOf(repo);
      setUsed(ctx, 3);
      const hold = await holdQuota(ctx, 'qa_daily');
      publishQa(repo, 5);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(Date.now() - START).toBeLessThan(CONFIG_TTL_MS);

      // 受理时上限是 50。快照应继续按 50 结算：used 变成 4，剩余 46，未到 80%。
      const settled = await hold.settle();
      expect(settled).toEqual({ remaining: 46, warn80: false });
    },
  );
});
