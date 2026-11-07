/**
 * AC-16-6 AC-G-15：export_daily 不走 holdQuota。
 * 预留不写 warn。limit=5 第 4 次成功记一次 quota_warn。同一笔再结算抛错且不重复埋点。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetExportMock } from '@/mocks/export-handlers';
import { server } from '@/mocks/node';
import { mockPpt, pptLinkHandlers } from '@/mocks/ppt-handlers';
import { shanghaiDate } from '@/server/kb/clock';
import type { EventRow } from '@/server/kb/repo/types';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { getQuota } from '@/server/kb/services/quota';
import { createExport, getExport, type Schedule } from '@/server/export/service';
import { UID, memCtx } from '../kb/helpers';
import { memoryPorts } from './fakes';

const DAY = '2026-10-28';

function setup(limit = 5) {
  const ctx = memCtx();
  if (limit !== 5) ctx.repo.quotaOverrides.set(UID, { export_daily: limit });
  const sink = {
    warns: ctx.repo.warns,
    usage: ctx.repo.usage,
    insertEvents: (rows: EventRow[]) => ctx.repo.insertEvents(rows),
    now: () => ctx.clock.now(),
  };
  const bag = memoryPorts(
    async (userId) => (await ctx.repo.getQuotaLimits(userId)).export_daily ?? 0,
    sink,
  );
  const tasks: Array<() => Promise<void>> = [];
  const schedule: Schedule = (task) => {
    tasks.push(task);
  };
  return {
    ctx,
    ...bag,
    schedule,
    flush: () => Promise.all(tasks.splice(0).map((task) => task())),
  };
}

function warnEvents(ctx: ReturnType<typeof memCtx>) {
  return ctx.repo.events.filter((event) => event.user_id === UID && event.name === 'quota_warn');
}

async function exportItem(ctx: ReturnType<typeof memCtx>) {
  const body = await getQuota(ctx);
  const item = body.items.find((row) => row.key === 'export_daily');
  if (!item) throw new Error('export_daily missing');
  return item;
}

async function seed(repo: MemoryRepo) {
  const space = await repo.insertSpace({
    user_id: UID,
    name: '笔记',
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const cat = await repo.insertCategory({
    user_id: UID,
    space_id: space.id,
    parent_id: null,
    name: '算法',
    sort: 0,
  });
  await repo.insertEntry({
    user_id: UID,
    space_id: space.id,
    category_id: cat.id,
    title: '一条',
    question: '怎么找',
    key_points: ['先排序'],
    content_md: '正文',
    tags: ['查找'],
    difficulty: 'junior',
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });
}

describe('AC-16-6 AC-G-15 export_daily 结算 warn80', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetExportMock();
    mockPpt.reset();
  });

  it('预留不写 warn，limit=5 第 4 次成功记一次，重复 settle 不重复埋点', async () => {
    const s = setup(5);
    expect(shanghaiDate(s.ctx.clock.now())).toBe(DAY);
    const held = await s.quota.reserve(UID, crypto.randomUUID());
    if (!held) throw new Error('reserve missing');
    await s.quota.release(UID, held);
    expect(await s.ctx.repo.getQuotaWarnKinds(UID, DAY)).toEqual([]);
    expect(warnEvents(s.ctx)).toEqual([]);
    expect(await exportItem(s.ctx)).toMatchObject({ used: 0, reserved: 0, warn80: false });

    const take = async () => {
      const reserved = await s.quota.reserve(UID, crypto.randomUUID());
      if (!reserved) throw new Error('reserve missing');
      return reserved;
    };
    const early = [];
    for (let n = 0; n < 3; n += 1) early.push(await s.quota.settle(UID, await take()));
    expect(early).toEqual([
      { remaining: 4, warn80: false },
      { remaining: 3, warn80: false },
      { remaining: 2, warn80: false },
    ]);
    expect(warnEvents(s.ctx)).toEqual([]);
    expect(await exportItem(s.ctx)).toMatchObject({ used: 3, warn80: false });

    const fourth = await take();
    expect(await s.quota.settle(UID, fourth)).toEqual({ remaining: 1, warn80: true });
    expect(warnEvents(s.ctx).map((event) => event.props)).toEqual([
      { key: 'export_daily', used: 4, limit: 5 },
    ]);
    expect(await s.ctx.repo.getQuotaWarnKinds(UID, DAY)).toEqual(['export_daily']);
    expect(await exportItem(s.ctx)).toMatchObject({
      used: 4,
      reserved: 0,
      remaining: 1,
      warn80: true,
    });

    expect(await s.quota.settle(UID, await take())).toEqual({ remaining: 0, warn80: false });
    expect(warnEvents(s.ctx)).toHaveLength(1);
    expect(await exportItem(s.ctx)).toMatchObject({ used: 5, remaining: 0, warn80: true });

    await expect(s.quota.settle(UID, fourth)).rejects.toThrow(/settle/);
    expect(warnEvents(s.ctx)).toHaveLength(1);
    expect(await exportItem(s.ctx)).toMatchObject({ used: 5, warn80: true });
  });

  it('埋点失败仍返回 warn80，limit=1 的成功导出把这一次放在任务上', async () => {
    const broken = setup(1);
    vi.spyOn(broken.ctx.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    const reserved = await broken.quota.reserve(UID, crypto.randomUUID());
    if (!reserved) throw new Error('reserve missing');
    await expect(broken.quota.settle(UID, reserved)).resolves.toEqual({
      remaining: 0,
      warn80: true,
    });
    expect(broken.ctx.repo.events).toEqual([]);
    expect(await exportItem(broken.ctx)).toMatchObject({ used: 1, warn80: true });

    const s = setup(1);
    await seed(s.ctx.repo);
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    expect(created).not.toHaveProperty('warn80');
    await s.flush();
    expect(await getExport(s.ctx, created.id, s.ports)).toMatchObject({
      status: 'succeeded',
      quota_remaining: 0,
      warn80: true,
    });
    expect(warnEvents(s.ctx).map((event) => event.props)).toEqual([
      { key: 'export_daily', used: 1, limit: 1 },
    ]);
  });

  it('MSW 成功才记 used，第 4 次 warn80 为真，再轮询不另记', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-10-28T02:00:00Z');
    vi.setSystemTime(start);
    const quota = async () => {
      const response = await fetch('http://localhost/api/v1/quota', {
        headers: { 'x-client-now': String(Date.now()) },
      });
      const body = (await response.json()) as {
        items: {
          key: string;
          used: number;
          reserved: number;
          remaining: number;
          warn80?: boolean;
        }[];
      };
      const item = body.items.find((row) => row.key === 'export_daily');
      if (!item) throw new Error('export_daily missing');
      return item;
    };
    const finish = async () => {
      const posted = await fetch('http://localhost/api/v1/exports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'all' }),
      });
      expect(posted.status).toBe(202);
      const created = (await posted.json()) as { id: string; status: string };
      expect(created.status).toBe('queued');
      const generating = await fetch(`http://localhost/api/v1/exports/${created.id}`);
      expect(await generating.json()).toMatchObject({ status: 'generating' });
      vi.setSystemTime(Date.now() + 1000);
      const done = await fetch(`http://localhost/api/v1/exports/${created.id}`);
      const body = (await done.json()) as {
        id: string;
        status: string;
        quota_remaining?: number;
        warn80?: boolean;
      };
      const again = await fetch(`http://localhost/api/v1/exports/${created.id}`);
      expect(await again.json()).toMatchObject({
        status: 'succeeded',
        quota_remaining: body.quota_remaining,
        warn80: body.warn80,
      });
      return body;
    };

    expect(await quota()).toMatchObject({ used: 0, reserved: 0, warn80: false });
    const early = [];
    for (let n = 0; n < 3; n += 1) early.push(await finish());
    expect(early.map((row) => row.warn80)).toEqual([false, false, false]);
    expect(await quota()).toMatchObject({ used: 3, remaining: 2, warn80: false });

    const fourth = await finish();
    expect(fourth).toMatchObject({ status: 'succeeded', quota_remaining: 1, warn80: true });
    expect(await quota()).toMatchObject({ used: 4, reserved: 0, remaining: 1, warn80: true });

    const fifth = await finish();
    expect(fifth).toMatchObject({ status: 'succeeded', quota_remaining: 0, warn80: false });
    expect(await quota()).toMatchObject({ used: 5, remaining: 0, warn80: true });
  });

  it('x-ppt-quota=export 与任务结算共用 export_daily，第一次成功就是第 4 次', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-10-28T02:00:00Z');
    vi.setSystemTime(start);
    server.use(...pptLinkHandlers);
    const headers = { 'x-ppt-quota': 'export' };
    const quota = async () => {
      const response = await fetch('http://localhost/api/v1/quota', { headers });
      const body = (await response.json()) as {
        items: { key: string; used: number; remaining: number; warn80?: boolean }[];
      };
      const item = body.items.find((row) => row.key === 'export_daily');
      if (!item) throw new Error('export_daily missing');
      return item;
    };
    const finish = async () => {
      const posted = await fetch('http://localhost/api/v1/exports', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'all' }),
      });
      expect(posted.status).toBe(202);
      const created = (await posted.json()) as { id: string; status: string; warn80?: boolean };
      expect(created.status).toBe('queued');
      expect(created.warn80).toBeUndefined();
      const generating = await fetch(`http://localhost/api/v1/exports/${created.id}`, { headers });
      expect(await generating.json()).toMatchObject({ status: 'generating' });
      vi.setSystemTime(Date.now() + 1000);
      const done = await fetch(`http://localhost/api/v1/exports/${created.id}`, { headers });
      return (await done.json()) as { status: string; quota_remaining?: number; warn80?: boolean };
    };

    expect(await quota()).toMatchObject({ used: 3, remaining: 2, warn80: false });
    expect(await finish()).toMatchObject({ status: 'succeeded', quota_remaining: 1, warn80: true });
    expect(await quota()).toMatchObject({ used: 4, remaining: 1, warn80: true });
    expect(await finish()).toMatchObject({
      status: 'succeeded',
      quota_remaining: 0,
      warn80: false,
    });
    expect(await quota()).toMatchObject({ used: 5, remaining: 0, warn80: true });
  });
});
