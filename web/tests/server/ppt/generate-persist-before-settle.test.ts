/** 文件和项目行写成功之后才结算 ppt_daily。落库失败退回；结算失败不把行改成 failed。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pptProjectView } from '@/server/ppt/project-service';
import { setPptDownloadDb, pptDownloadDb } from '@/server/ppt/download';
import { generatePptFromRepo } from '@/server/ppt/generate-service';
import {
  createPptProject,
  generatePpt,
  getPptProject,
  PptDb,
  updatePptProject,
  type PptSchedule,
} from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { setPptStorage, supabasePptStorage } from '@/server/ppt/storage';
import { memCtx, UID } from '../kb/helpers';
import { installMemDeps } from '../kb/route-helpers';
import { fakePptTable } from './fake-project-table';

const faults = vi.hoisted(() => ({
  save: null as Error | null,
  order: [] as string[],
}));

vi.mock('@/server/ppt/supabase-adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/ppt/supabase-adapter')>();
  return {
    ...actual,
    async savePptDownloadIfConfigured(
      row: Parameters<typeof actual.savePptDownloadIfConfigured>[0],
      env?: Parameters<typeof actual.savePptDownloadIfConfigured>[1],
    ) {
      faults.order.push('save');
      if (faults.save) throw faults.save;
      await actual.savePptDownloadIfConfigured(row, env ?? {});
    },
  };
});

const DATE = '2026-10-28';
const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const OUTLINE = [page('开场'), page('方法'), page('收束')];
const st = installMemDeps();
const pending: Array<() => Promise<void>> = [];
const schedule: PptSchedule = (task) => {
  pending.push(task);
};
const flush = async () => {
  for (const task of pending.splice(0)) await task();
};

beforeEach(() => {
  pending.length = 0;
  faults.save = null;
  faults.order.length = 0;
  setPptStorage(null);
  setPptDownloadDb(null);
});
afterEach(() => {
  setPptStorage(null);
  setPptDownloadDb(null);
  vi.restoreAllMocks();
});

async function usage() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function memoryProject() {
  const ctx = memCtx(st.repo);
  const conv = await st.repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '虚构书稿',
    book_author: null,
  });
  const db = new PptDb();
  const created = await createPptProject(ctx, db, { conversation_id: conv.id });
  updatePptProject(ctx, db, created.id, { outline: OUTLINE, template_id: 'candy_purple' });
  return { ctx, db, id: created.id };
}

async function repoProject() {
  const db = fakePptTable();
  const repo = new SupabasePptProjectRepo(db.client);
  setPptStorage(supabasePptStorage(db.client));
  const created = await repo.create({
    user_id: UID,
    conversation_id: crypto.randomUUID(),
    outline: OUTLINE,
    template_id: 'candy_purple',
    status: 'draft',
    step: 'template',
    stale_flags: { generate: true },
  });
  return { db, repo, id: created.id, ctx: memCtx(st.repo) };
}

function spySettle() {
  const settled: Array<{ warn80: boolean; remaining: number }> = [];
  const orig = st.repo.settleQuota.bind(st.repo);
  const settle = vi
    .spyOn(st.repo, 'settleQuota')
    .mockImplementation(async (user, key, date, limit) => {
      faults.order.push('settle');
      const row = await orig(user, key, date, limit);
      settled.push({ warn80: row.warn80, remaining: row.remaining });
      return row;
    });
  const release = vi.spyOn(st.repo, 'releaseQuota');
  return { settled, settle, release };
}

describe('PPT 生成先落库后结算', () => {
  it('repo.update 失败则 failed、ppt.failed，ppt_daily 回到生成前', async () => {
    const before = await usage();
    const { repo, id, ctx } = await repoProject();
    const update = repo.update.bind(repo);
    vi.spyOn(repo, 'update').mockImplementation(async (userId, projectId, patch) => {
      if (patch.status === 'succeeded') throw new Error('ppt row update failed');
      return update(userId, projectId, patch);
    });
    const { settle, release } = spySettle();
    expect((await generatePptFromRepo(ctx, repo, id, schedule)).status).toBe('generating');
    expect(await usage()).toEqual({ used: before.used, reserved: before.reserved + 1 });
    await flush();
    const row = await repo.get(UID, id);
    expect(row).toMatchObject({
      status: 'failed',
      error: 'ppt.failed',
      outline: OUTLINE,
      file_key: null,
    });
    expect(pptProjectView(row!)).toMatchObject({ status: 'failed', error: 'ppt.failed' });
    expect(settle).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await usage()).toEqual(before);
  });

  it('savePptDownloadIfConfigured 失败则 failed、ppt.failed，ppt_daily 回到生成前', async () => {
    const before = await usage();
    const { ctx, db, id } = await memoryProject();
    faults.save = new Error('ppt row write failed');
    const { settle, release } = spySettle();
    expect((await generatePpt(ctx, db, id, schedule)).status).toBe('generating');
    expect(await usage()).toEqual({ used: before.used, reserved: before.reserved + 1 });
    await flush();
    expect(getPptProject(ctx, db, id)).toMatchObject({
      status: 'failed',
      error: 'ppt.failed',
      outline: OUTLINE,
      file_expires_at: null,
    });
    expect(pptDownloadDb().rows.get(id)).toBeUndefined();
    expect(settle).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await usage()).toEqual(before);
    expect(before).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-16-6 内存路径只结算一次，第 2 次成功后 warn80', async () => {
    const { ctx, db, id } = await memoryProject();
    const { settled, settle } = spySettle();
    await generatePpt(ctx, db, id, schedule);
    await flush();
    await generatePpt(ctx, db, id, schedule);
    await flush();
    expect(settle).toHaveBeenCalledTimes(2);
    expect(faults.order).toEqual(['save', 'settle', 'save', 'settle']);
    expect(settled).toEqual([
      { warn80: false, remaining: 2 },
      { warn80: true, remaining: 1 },
    ]);
    expect(await usage()).toEqual({ used: 2, reserved: 0 });
    expect(getPptProject(ctx, db, id)).toMatchObject({ status: 'succeeded', error: null });
  });

  it('AC-16-6 仓储路径先写行再结算，第 2 次成功后 warn80', async () => {
    const { repo, id, ctx } = await repoProject();
    const update = repo.update.bind(repo);
    vi.spyOn(repo, 'update').mockImplementation(async (userId, projectId, patch) => {
      if (patch.status === 'succeeded') faults.order.push('row');
      return update(userId, projectId, patch);
    });
    const { settled, settle } = spySettle();
    await generatePptFromRepo(ctx, repo, id, schedule);
    await flush();
    await generatePptFromRepo(ctx, repo, id, schedule);
    await flush();
    expect(settle).toHaveBeenCalledTimes(2);
    expect(faults.order).toEqual(['row', 'settle', 'row', 'settle']);
    expect(settled).toEqual([
      { warn80: false, remaining: 2 },
      { warn80: true, remaining: 1 },
    ]);
    expect(await usage()).toEqual({ used: 2, reserved: 0 });
    const row = await repo.get(UID, id);
    expect(pptProjectView(row!)).toMatchObject({ status: 'succeeded', error: null });
  });

  it('结算失败保持 succeeded 并 release，不改成 ppt.failed', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    vi.spyOn(st.repo, 'settleQuota').mockRejectedValue(new Error('settle failed'));
    const release = vi.spyOn(st.repo, 'releaseQuota');
    const memory = await memoryProject();
    await generatePpt(memory.ctx, memory.db, memory.id, schedule);
    await flush();
    expect(getPptProject(memory.ctx, memory.db, memory.id)).toMatchObject({
      status: 'succeeded',
      error: null,
    });
    expect(getPptProject(memory.ctx, memory.db, memory.id).file_expires_at).toEqual(
      expect.any(String),
    );
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    const repoCase = await repoProject();
    const update = repoCase.repo.update.bind(repoCase.repo);
    const statuses: string[] = [];
    vi.spyOn(repoCase.repo, 'update').mockImplementation(async (userId, projectId, patch) => {
      if (patch.status) statuses.push(patch.status);
      return update(userId, projectId, patch);
    });
    await generatePptFromRepo(repoCase.ctx, repoCase.repo, repoCase.id, schedule);
    await flush();
    expect(statuses).toEqual(['generating', 'succeeded']);
    const row = await repoCase.repo.get(UID, repoCase.id);
    expect(pptProjectView(row!)).toMatchObject({ status: 'succeeded', error: null });
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(release).toHaveBeenCalledTimes(2);
    expect(logged.filter((line) => line.includes('settle failed'))).toEqual([]);
    expect(logged).toContain(JSON.stringify({ code: 'PPT_QUOTA_SETTLE_FAILED' }));
    const events = st.repo.events.filter((event) => event.name === 'ppt_generate');
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.props.success === true)).toBe(true);
  });
});
