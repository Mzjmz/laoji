import { describe, expect, it } from 'vitest';
import { createExport, getExport, SIGNED_URL_SEC } from '@/server/export/service';
import type { Schedule } from '@/server/export/service';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { OTHER, UID, memCtx } from '../kb/helpers';
import { memoryPorts } from './fakes';
import { unzip } from './unzip';

function setup(limit = 5) {
  const ctx = memCtx();
  if (limit !== 5) ctx.repo.quotaOverrides.set(UID, { export_daily: limit });
  const bag = memoryPorts(
    async (userId) => (await ctx.repo.getQuotaLimits(userId)).export_daily ?? 0,
  );
  const tasks: Array<() => Promise<void>> = [];
  const schedule: Schedule = (task) => tasks.push(task);
  return {
    ctx,
    ...bag,
    tasks,
    schedule,
    flush: () => Promise.all(tasks.splice(0).map((t) => t())),
  };
}

async function seed(
  repo: MemoryRepo,
  userId: string,
  spaceName: string,
  title: string,
  content: string,
) {
  const space = await repo.insertSpace({
    user_id: userId,
    name: spaceName,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const cat = await repo.insertCategory({
    user_id: userId,
    space_id: space.id,
    parent_id: null,
    name: '算法',
    sort: 0,
  });
  const entry = await repo.insertEntry({
    user_id: userId,
    space_id: space.id,
    category_id: cat.id,
    title,
    question: '怎么找',
    key_points: ['先排序'],
    content_md: content,
    tags: ['查找'],
    difficulty: 'junior',
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });
  return { space, entry };
}

describe('createExport / getExport', () => {
  it('空知识库得到仅含 README 的 zip，并结算配额', async () => {
    const s = setup();
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    expect(created).toMatchObject({
      status: 'queued',
      scope: 'all',
      download_url: null,
      expires_at: null,
    });
    expect(s.storage.objects.size).toBe(0);
    await s.flush();
    const got = await getExport(s.ctx, created.id, s.ports);
    expect(got.status).toBe('succeeded');
    expect(got.expires_at).toBe('2026-10-29T02:00:00.000Z');
    expect(got.download_url).toContain(`e=${SIGNED_URL_SEC}`);
    const zip = s.storage.objects.get(`${UID}/${created.id}.zip`);
    expect(unzip(zip!).get('README.md')?.toString('utf8')).toBe('本次导出没有条目。\n');
    expect([...s.quota.rows.values()].map((r) => r.status)).toEqual(['settled']);
  });

  it('导出自己的中文条目，不包含他人数据，超过一页也会全部收录', async () => {
    const s = setup();
    const { space } = await seed(s.ctx.repo, UID, '算法笔记', '二分查找', '中文正文');
    await seed(s.ctx.repo, OTHER, '别人的空间', '机密', '不要出现');
    for (let i = 0; i < 50; i += 1) {
      await s.ctx.repo.insertEntry({
        user_id: UID,
        space_id: space.id,
        category_id: (await s.ctx.repo.listCategories(UID, space.id))[0].id,
        title: `补充${i}`,
        question: null,
        key_points: [],
        content_md: `正文${i}`,
        tags: [],
        difficulty: null,
        source_type: 'manual',
        source_ref_id: null,
        status: 'draft',
      });
    }
    const created = await createExport(
      s.ctx,
      { scope: 'space', space_id: space.id },
      s.schedule,
      s.ports,
    );
    await s.flush();
    const files = unzip(s.storage.objects.get(`${UID}/${created.id}.zip`)!);
    const names = [...files.keys()];
    expect(names).toHaveLength(51);
    expect(
      names.some(
        (n) => n.startsWith('算法笔记-') && n.includes('/算法-') && n.includes('二分查找-'),
      ),
    ).toBe(true);
    const md = [...files.values()].map((b) => b.toString('utf8')).join('\n');
    expect(md).toContain('中文正文');
    expect(md).toContain('怎么找');
    expect(md).not.toContain('机密');
    expect(md).not.toContain('不要出现');
  });

  it('已删除条目不进入压缩包', async () => {
    const s = setup();
    const { entry } = await seed(s.ctx.repo, UID, '笔记', '会删', '正文');
    await s.ctx.repo.softDeleteEntry(UID, entry.id);
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    expect(unzip(s.storage.objects.get(`${UID}/${created.id}.zip`)!).has('README.md')).toBe(true);
  });

  it('scope=space 缺 space_id 为 422，他人空间为 404，都不占配额', async () => {
    const s = setup(1);
    const missing = createExport(s.ctx, { scope: 'space' }, s.schedule, s.ports);
    await expect(missing).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: { field: 'space_id', reason: 'required' },
    });
    const other = await seed(s.ctx.repo, OTHER, '别人', 't', 'c');
    const gone = createExport(
      s.ctx,
      { scope: 'space', space_id: other.space.id },
      s.schedule,
      s.ports,
    );
    await expect(gone).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(createExport(s.ctx, { scope: 'nope' }, s.schedule, s.ports)).rejects.toMatchObject(
      { status: 400, code: 'VALIDATION_ERROR' },
    );
    expect(s.quota.rows.size).toBe(0);
    expect(s.tasks).toHaveLength(0);
  });

  it('超额 429，失败释放预留后可以再导出', async () => {
    const s = setup(1);
    s.storage.failUpload = true;
    const failed = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    expect(await s.jobs.get(UID, failed.id)).toMatchObject({
      status: 'failed',
      error: 'export_failed',
    });
    expect([...s.quota.rows.values()][0].status).toBe('released');
    s.storage.failUpload = false;
    const again = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    expect((await getExport(s.ctx, again.id, s.ports)).status).toBe('succeeded');
    const third = createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await expect(third).rejects.toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: {
        key: 'export_daily',
        limit: 1,
        remaining: 0,
        reset_at: '2026-10-28T16:00:00.000Z',
      },
    });
  });

  it('他人的任务 404，过期 410，未完成没有下载链接', async () => {
    const s = setup();
    const queued = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    expect(await getExport(s.ctx, queued.id, s.ports)).toMatchObject({
      status: 'queued',
      download_url: null,
    });
    await s.jobs.insert({
      id: '44444444-4444-4444-8444-444444444444',
      user_id: OTHER,
      scope: 'all',
      space_id: null,
      created_at: '2026-10-28T02:00:00.000Z',
    });
    await expect(
      getExport(s.ctx, '44444444-4444-4444-8444-444444444444', s.ports),
    ).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    await s.jobs.update(UID, queued.id, {
      status: 'succeeded',
      storage_path: `${UID}/${queued.id}.zip`,
      expires_at: '2026-10-28T02:00:00.000Z',
      finished_at: '2026-10-28T02:00:00.000Z',
    });
    await expect(getExport(s.ctx, queued.id, s.ports)).rejects.toMatchObject({
      status: 410,
      code: 'GONE',
      details: { reason: 'expired' },
    });
    await expect(getExport(s.ctx, 'not-a-uuid', s.ports)).rejects.toMatchObject({ status: 400 });
  });

  it('写入任务失败时释放预留', async () => {
    const s = setup(1);
    s.jobs.insert = async () => {
      throw new Error('insert failed');
    };
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toThrow(
      'insert failed',
    );
    expect([...s.quota.rows.values()][0].status).toBe('released');
    expect(s.tasks).toHaveLength(0);
  });
});
