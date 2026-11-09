import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { EXPORT_STALE_MS, createExport, getExport, type Schedule } from '@/server/export/service';
import { supabaseExportPorts } from '@/server/export/supabase';
import type { MemoryRepo } from '@/server/kb/repo/memory';
import { UID, memCtx } from '../kb/helpers';
import { memoryPorts } from './fakes';

const BASE = Date.parse('2026-10-28T02:00:00.000Z');

function setup() {
  const ctx = memCtx();
  let nowMs = BASE;
  ctx.clock = { now: () => new Date(nowMs) };
  const bag = memoryPorts(
    async (userId) => (await ctx.repo.getQuotaLimits(userId)).export_daily ?? 0,
  );
  const tasks: Array<() => Promise<void>> = [];
  const schedule: Schedule = (task) => tasks.push(task);
  return {
    ctx,
    ...bag,
    schedule,
    flush: () => Promise.all(tasks.splice(0).map((task) => task())),
    now: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

async function seedOne(repo: MemoryRepo) {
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
    title: '有条目',
    question: null,
    key_points: [],
    content_md: '正文',
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });
}

async function put(
  s: ReturnType<typeof setup>,
  status: 'queued' | 'generating' | 'succeeded',
  anchorMs: number,
) {
  const id = crypto.randomUUID();
  const at = new Date(anchorMs).toISOString();
  await s.jobs.insert({
    id,
    user_id: UID,
    scope: 'all',
    space_id: null,
    created_at: status === 'queued' ? at : new Date(s.now()).toISOString(),
  });
  if (status !== 'queued') {
    await s.jobs.update(UID, id, {
      status,
      started_at: status === 'generating' ? at : null,
      ...(status === 'succeeded'
        ? { finished_at: at, expires_at: new Date(s.now() + 60_000).toISOString() }
        : {}),
    });
  }
  return id;
}

describe('export stale jobs', () => {
  it('generating 超过 20 分钟变成 failed', async () => {
    const s = setup();
    const id = await put(s, 'generating', s.now() - EXPORT_STALE_MS - 1);
    expect(await getExport(s.ctx, id, s.ports)).toMatchObject({
      status: 'failed',
      download_url: null,
    });
    expect(await s.jobs.get(UID, id)).toMatchObject({
      status: 'failed',
      error: 'export_failed',
      finished_at: new Date(s.now()).toISOString(),
    });
  });

  it('generating 19 分 59 秒仍是 generating', async () => {
    const s = setup();
    const started = new Date(s.now() - (EXPORT_STALE_MS - 1000)).toISOString();
    const id = await put(s, 'generating', s.now() - (EXPORT_STALE_MS - 1000));
    expect(await getExport(s.ctx, id, s.ports)).toMatchObject({
      status: 'generating',
      download_url: null,
    });
    expect(await s.jobs.get(UID, id)).toMatchObject({
      status: 'generating',
      started_at: started,
      finished_at: null,
      error: null,
    });
  });

  it('queued 超过 20 分钟变成 failed', async () => {
    const s = setup();
    const id = await put(s, 'queued', s.now() - EXPORT_STALE_MS - 1);
    expect((await getExport(s.ctx, id, s.ports)).status).toBe('failed');
    expect(await s.jobs.get(UID, id)).toMatchObject({
      status: 'failed',
      error: 'export_failed',
      finished_at: new Date(s.now()).toISOString(),
    });
  });

  it('已经 succeeded 时 transition 返回 false，状态不变', async () => {
    const s = setup();
    const id = await put(s, 'succeeded', s.now() - EXPORT_STALE_MS - 1);
    const before = await s.jobs.get(UID, id);
    const wrote = await s.jobs.transition(UID, id, ['generating'], {
      status: 'succeeded',
      storage_path: `${UID}/${id}.zip`,
      error: null,
      finished_at: new Date(s.now()).toISOString(),
      expires_at: new Date(s.now() + 1000).toISOString(),
    });
    expect(wrote).toBe(false);
    expect(await s.jobs.get(UID, id)).toEqual(before);
    expect((await getExport(s.ctx, id, s.ports)).status).toBe('succeeded');
  });

  it('过期失败之后迟到的 succeeded 仍是 failed', async () => {
    const s = setup();
    await seedOne(s.ctx.repo);
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    const upload = s.storage.upload.bind(s.storage);
    s.storage.upload = async (path, body) => {
      s.setNow(s.now() + EXPORT_STALE_MS + 1);
      expect((await getExport(s.ctx, created.id, s.ports)).status).toBe('failed');
      return upload(path, body);
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await s.flush();
      expect(await s.jobs.get(UID, created.id)).toMatchObject({
        status: 'failed',
        error: 'export_failed',
        storage_path: null,
      });
      expect([...s.quota.rows.values()][0]?.status).toBe('settled');
      expect(s.ctx.repo.events.filter((event) => event.name === 'export_md')).toEqual([
        expect.objectContaining({
          name: 'export_md',
          props: { scope: 'all', entry_count: 0, success: false },
        }),
      ]);
      expect(spy).toHaveBeenCalledWith(JSON.stringify({ code: 'EXPORT_JOB_STALE' }));
    } finally {
      spy.mockRestore();
    }
  });

  it('两次 GET 只迁移一次', async () => {
    const s = setup();
    const id = await put(s, 'generating', s.now() - EXPORT_STALE_MS - 1);
    const spy = vi.spyOn(s.jobs, 'transition');
    const first = await getExport(s.ctx, id, s.ports);
    const second = await getExport(s.ctx, id, s.ports);
    expect(first.status).toBe('failed');
    expect(second).toMatchObject({ status: 'failed', download_url: null });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await spy.mock.results[0]?.value).toBe(true);
    expect(spy.mock.calls[0]?.[2]).toEqual(['queued', 'generating']);
    expect(spy.mock.calls[0]?.[4]).toBe(new Date(s.now() - EXPORT_STALE_MS).toISOString());
    expect((await s.jobs.get(UID, id))?.finished_at).toBe(new Date(s.now()).toISOString());
  });

  it('判超时成功时恰好记一条 export_md，success 为 false，entry_count 为 0', async () => {
    const s = setup();
    const id = await put(s, 'generating', s.now() - EXPORT_STALE_MS - 1);
    expect(await getExport(s.ctx, id, s.ports)).toMatchObject({
      status: 'failed',
      download_url: null,
    });
    const rows = s.ctx.repo.events.filter((event) => event.name === 'export_md');
    expect(rows).toEqual([
      expect.objectContaining({
        user_id: UID,
        name: 'export_md',
        props: { scope: 'all', entry_count: 0, success: false },
      }),
    ]);
    expect(Object.keys(rows[0]!.props).sort()).toEqual(['entry_count', 'scope', 'success']);
  });

  it('连续两次 GET 只记一条 export_md', async () => {
    const s = setup();
    const id = await put(s, 'queued', s.now() - EXPORT_STALE_MS - 1);
    expect((await getExport(s.ctx, id, s.ports)).status).toBe('failed');
    expect((await getExport(s.ctx, id, s.ports)).status).toBe('failed');
    const rows = s.ctx.repo.events.filter((event) => event.name === 'export_md');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.props).toEqual({ scope: 'all', entry_count: 0, success: false });

    const lost = await put(s, 'generating', s.now() - EXPORT_STALE_MS - 1);
    const spy = vi.spyOn(s.jobs, 'transition').mockResolvedValue(false);
    try {
      expect((await getExport(s.ctx, lost, s.ports)).status).toBe('generating');
      expect(s.ctx.repo.events.filter((event) => event.name === 'export_md')).toHaveLength(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('埋点写入抛错时 GET 仍返回 failed', async () => {
    const s = setup();
    const id = await put(s, 'generating', s.now() - EXPORT_STALE_MS - 1);
    const spy = vi.spyOn(s.ctx.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    try {
      expect(await getExport(s.ctx, id, s.ports)).toMatchObject({
        status: 'failed',
        download_url: null,
      });
      expect(await s.jobs.get(UID, id)).toMatchObject({
        status: 'failed',
        error: 'export_failed',
      });
      expect(s.ctx.repo.events.filter((event) => event.name === 'export_md')).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('supabase export transition', () => {
  it('条件更新加 select id，改到一行才返回 true', async () => {
    const calls: string[] = [];
    let rows: { id: string }[] = [{ id: 'job-1' }];
    let error: { message: string } | null = null;
    const api: Record<string, unknown> = {};
    const chain = (name: string, args: unknown[]) => {
      calls.push(
        name === 'select' || name === 'or' || name === 'in'
          ? `${name}:${JSON.stringify(args)}`
          : name,
      );
      if (name === 'select') return Promise.resolve({ data: rows, error });
      return api;
    };
    for (const name of ['update', 'eq', 'in', 'or', 'select']) {
      api[name] = (...args: unknown[]) => chain(name, args);
    }
    const ports = supabaseExportPorts({ from: () => api } as unknown as SupabaseClient);
    const cutoff = '2026-10-28T01:40:00.000Z';
    const patch = {
      status: 'failed' as const,
      error: 'export_failed',
      finished_at: '2026-10-28T02:00:00.000Z',
    };
    expect(
      await ports.jobs.transition('user-1', 'job-1', ['queued', 'generating'], patch, cutoff),
    ).toBe(true);
    expect(calls).toContain('select:["id"]');
    expect(calls).toContain(
      `or:["and(status.eq.queued,created_at.lt.\\"${cutoff}\\"),and(status.eq.generating,started_at.lt.\\"${cutoff}\\")"]`,
    );
    rows = [];
    calls.length = 0;
    expect(
      await ports.jobs.transition('user-1', 'job-1', ['generating'], { status: 'succeeded' }),
    ).toBe(false);
    expect(calls).not.toContain(expect.stringContaining('or:'));
    error = { message: 'no' };
    await expect(ports.jobs.transition('user-1', 'job-1', ['generating'], patch)).rejects.toThrow(
      'export update failed',
    );
  });
});
