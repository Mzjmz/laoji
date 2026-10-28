import { describe, expect, it, vi } from 'vitest';
import { createExport, getExport } from '@/server/export/service';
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
  it('空知识库 422 EXPORT_EMPTY，不预留、不建任务、不上传', async () => {
    const s = setup();
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toMatchObject({
      status: 422,
      code: 'EXPORT_EMPTY',
    });
    expect(s.quota.rows.size).toBe(0);
    expect(s.jobs.rows.size).toBe(0);
    expect(s.storage.objects.size).toBe(0);
    expect(s.tasks).toHaveLength(0);
  });

  it('指定空间没有条目时 422，其他空间的条目不计入', async () => {
    const s = setup();
    await seed(s.ctx.repo, UID, '有', 't', 'c');
    const empty = await s.ctx.repo.insertSpace({
      user_id: UID,
      name: '空',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 1,
      is_system: false,
    });
    await expect(
      createExport(s.ctx, { scope: 'space', space_id: empty.id }, s.schedule, s.ports),
    ).rejects.toMatchObject({ status: 422, code: 'EXPORT_EMPTY' });
    expect(s.quota.rows.size).toBe(0);
    expect(s.jobs.rows.size).toBe(0);
    expect(s.storage.objects.size).toBe(0);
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
    expect(names).toContain('算法笔记/算法/二分查找.md');
    const md = [...files.values()].map((b) => b.toString('utf8')).join('\n');
    expect(md).toContain('中文正文');
    expect(md).toContain('怎么找');
    expect(md).not.toContain('机密');
    expect(md).not.toContain('不要出现');
  });

  it('已删除条目不进入压缩包，全部删除后 422', async () => {
    const s = setup();
    const { space, entry } = await seed(s.ctx.repo, UID, '笔记', '会删', '不要出现');
    const catId = (await s.ctx.repo.listCategories(UID, space.id))[0].id;
    const live = await s.ctx.repo.insertEntry({
      user_id: UID,
      space_id: space.id,
      category_id: catId,
      title: '留下',
      question: null,
      key_points: [],
      content_md: '留下正文',
      tags: [],
      difficulty: null,
      source_type: 'manual',
      source_ref_id: null,
      status: 'active',
    });
    await s.ctx.repo.softDeleteEntry(UID, entry.id);
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    const text = [...unzip(s.storage.objects.get(`${UID}/${created.id}.zip`)!).values()]
      .map((b) => b.toString('utf8'))
      .join('\n');
    expect(text).toContain('留下正文');
    expect(text).not.toContain('不要出现');
    await s.ctx.repo.softDeleteEntry(UID, live.id);
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toMatchObject({
      status: 422,
      code: 'EXPORT_EMPTY',
    });
    expect(s.storage.objects.size).toBe(1);
    expect([...s.quota.rows.values()].filter((r) => r.status !== 'settled')).toEqual([]);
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
    await seed(s.ctx.repo, UID, '笔记', '有条目', '正文');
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
    await seed(s.ctx.repo, UID, '笔记', '有条目', '正文');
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
    await seed(s.ctx.repo, UID, '笔记', '有条目', '正文');
    s.jobs.insert = async () => {
      throw new Error('insert failed');
    };
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toThrow(
      'insert failed',
    );
    expect([...s.quota.rows.values()][0].status).toBe('released');
    expect(s.tasks).toHaveLength(0);
  });

  async function zipOf(s: ReturnType<typeof setup>) {
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    return unzip(s.storage.objects.get(`${UID}/${created.id}.zip`)!);
  }

  function parseFront(md: string): Record<string, unknown> {
    const matched = md.match(/^---\n([\s\S]*?)\n---\n/);
    if (!matched) throw new Error('missing front matter');
    const out: Record<string, unknown> = {};
    for (const line of matched[1].split('\n')) {
      const cut = line.indexOf(': ');
      if (cut <= 0) throw new Error(`bad yaml line: ${line}`);
      out[line.slice(0, cut)] = JSON.parse(line.slice(cut + 2));
    }
    return out;
  }

  it('非法字符标题替换成下划线，空段变成 untitled', async () => {
    const s = setup();
    const title = ' a/b:c*?"<>|\u0001. ';
    await seed(s.ctx.repo, UID, '笔记', title, '保留原文');
    await seed(s.ctx.repo, UID, '  ...  ', '...', '点');
    const files = await zipOf(s);
    expect([...files.keys()].sort()).toEqual(
      ['笔记/算法/a_b_c_______.md', 'untitled/算法/untitled.md'].sort(),
    );
    const text = files.get('笔记/算法/a_b_c_______.md')!.toString('utf8');
    expect(text).toContain(title);
    expect(text).toContain('保留原文');
  });

  it('同一标题三次得到 x.md、x(2).md、x(3).md', async () => {
    const s = setup();
    const space = await s.ctx.repo.insertSpace({
      user_id: UID,
      name: '笔记',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    });
    const cat = await s.ctx.repo.insertCategory({
      user_id: UID,
      space_id: space.id,
      parent_id: null,
      name: '算法',
      sort: 0,
    });
    for (const content of ['第一', '第二', '第三']) {
      await s.ctx.repo.insertEntry({
        user_id: UID,
        space_id: space.id,
        category_id: cat.id,
        title: 'x',
        question: null,
        key_points: [],
        content_md: content,
        tags: [],
        difficulty: null,
        source_type: 'manual',
        source_ref_id: null,
        status: 'active',
      });
    }
    const files = await zipOf(s);
    expect(files.get('笔记/算法/x.md')?.toString('utf8')).toContain('第一');
    expect(files.get('笔记/算法/x(2).md')?.toString('utf8')).toContain('第二');
    expect(files.get('笔记/算法/x(3).md')?.toString('utf8')).toContain('第三');
    expect([...files.keys()].sort()).toEqual(
      ['笔记/算法/x.md', '笔记/算法/x(2).md', '笔记/算法/x(3).md'].sort(),
    );
  });

  it('标题含 : # 时 front matter 仍能按 JSON 字符串解析', async () => {
    const s = setup();
    const title = '注意: # 标题';
    const { entry } = await seed(s.ctx.repo, UID, '笔记', title, '详解正文');
    const updated = await s.ctx.repo.updateEntry(UID, entry.id, entry.version, {
      tags: [title],
      difficulty: null,
    });
    const text = [...(await zipOf(s)).values()][0].toString('utf8');
    const front = parseFront(text);
    expect(front.id).toBe(entry.id);
    expect(front.tags).toEqual([title]);
    expect(front.source).toBe('manual');
    expect(front.created_at).toBe(updated?.created_at);
    expect(front.updated_at).toBe(updated?.updated_at);
    expect(front.difficulty).toBeUndefined();
    expect(text).toContain(title);
    expect(text).toContain('怎么找');
    expect(text).toContain('先排序');
    expect(text).toContain('详解正文');
  });

  it('空间和分类重名按创建顺序编号，没有分类时放在空间下', async () => {
    const s = setup();
    const repo = s.ctx.repo;
    const first = await repo.insertSpace({
      user_id: UID,
      name: 'A/B',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    });
    const second = await repo.insertSpace({
      user_id: UID,
      name: 'A_B',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 1,
      is_system: false,
    });
    const early = await repo.insertCategory({
      user_id: UID,
      space_id: first.id,
      parent_id: null,
      name: 'C/D',
      sort: 0,
    });
    const later = await repo.insertCategory({
      user_id: UID,
      space_id: first.id,
      parent_id: null,
      name: 'C_D',
      sort: 1,
    });
    const other = await repo.insertCategory({
      user_id: UID,
      space_id: second.id,
      parent_id: null,
      name: '算法',
      sort: 0,
    });
    const loose = await repo.insertCategory({
      user_id: UID,
      space_id: second.id,
      parent_id: null,
      name: '将被删除',
      sort: 1,
    });
    const row = {
      question: null,
      key_points: [] as string[],
      tags: [] as string[],
      difficulty: null,
      source_type: 'manual' as const,
      source_ref_id: null,
      status: 'active' as const,
    };
    await repo.insertEntry({
      user_id: UID,
      space_id: first.id,
      category_id: early.id,
      title: 't',
      content_md: '甲',
      ...row,
    });
    await repo.insertEntry({
      user_id: UID,
      space_id: first.id,
      category_id: later.id,
      title: 'X',
      content_md: '乙',
      ...row,
    });
    await repo.insertEntry({
      user_id: UID,
      space_id: first.id,
      category_id: later.id,
      title: 'x',
      content_md: '丙',
      ...row,
    });
    await repo.insertEntry({
      user_id: UID,
      space_id: second.id,
      category_id: other.id,
      title: 't',
      content_md: '丁',
      ...row,
    });
    await repo.insertEntry({
      user_id: UID,
      space_id: second.id,
      category_id: loose.id,
      title: '游离',
      content_md: '戊',
      ...row,
    });
    await repo.softDeleteCategory(UID, loose.id);
    const files = await zipOf(s);
    expect([...files.keys()].sort()).toEqual(
      [
        'A_B/C_D/t.md',
        'A_B/C_D(2)/X.md',
        'A_B/C_D(2)/x(2).md',
        'A_B(2)/算法/t.md',
        'A_B(2)/游离.md',
      ].sort(),
    );
    expect(files.get('A_B/C_D(2)/X.md')?.toString('utf8')).toContain('乙');
    expect(files.get('A_B/C_D(2)/x(2).md')?.toString('utf8')).toContain('丙');
  });
});

const BODY = 'ZSECRETZ正文';
const TITLE = '机密文件名';

function exportEvents(ctx: ReturnType<typeof memCtx>) {
  return ctx.repo.events.filter((event) => event.name === 'export_md');
}

describe('export_md', () => {
  it('成功写一条 success=true，entry_count 为导出条数，props 无正文和文件名', async () => {
    const s = setup();
    await seed(s.ctx.repo, UID, '笔记', TITLE, BODY);
    await seed(s.ctx.repo, UID, '另一本', '第二条', '另一段正文');
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    expect((await s.jobs.get(UID, created.id))?.status).toBe('succeeded');
    const rows = exportEvents(s.ctx);
    expect(rows).toEqual([
      expect.objectContaining({
        user_id: UID,
        name: 'export_md',
        props: { scope: 'all', entry_count: 2, success: true },
      }),
    ]);
    expect(Object.keys(rows[0]!.props).sort()).toEqual(['entry_count', 'scope', 'success']);
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(BODY);
    expect(blob).not.toContain(TITLE);
    expect(blob).not.toContain('另一段正文');
    expect(blob).not.toContain('.md');
    expect(blob).not.toContain('.zip');
    expect(blob).not.toContain(created.id);

    const space = await seed(s.ctx.repo, UID, '单空间', '仅此一条', BODY);
    s.ctx.repo.events.length = 0;
    const one = await createExport(
      s.ctx,
      { scope: 'space', space_id: space.space.id },
      s.schedule,
      s.ports,
    );
    await s.flush();
    expect((await s.jobs.get(UID, one.id))?.status).toBe('succeeded');
    expect(exportEvents(s.ctx).map((event) => event.props)).toEqual([
      { scope: 'space', entry_count: 1, success: true },
    ]);
    expect(JSON.stringify(exportEvents(s.ctx))).not.toContain(BODY);
  });

  it('上传失败写一条 success=false', async () => {
    const s = setup();
    await seed(s.ctx.repo, UID, '笔记', TITLE, BODY);
    s.storage.failUpload = true;
    const failed = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    expect(await s.jobs.get(UID, failed.id)).toMatchObject({
      status: 'failed',
      error: 'export_failed',
    });
    expect([...s.quota.rows.values()][0]?.status).toBe('released');
    const rows = exportEvents(s.ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.props).toEqual({ scope: 'all', entry_count: 1, success: false });
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(BODY);
    expect(blob).not.toContain(TITLE);
    expect(blob).not.toContain('.zip');
  });

  it('埋点写入抛错时任务仍 succeeded，配额仍结算', async () => {
    const s = setup();
    await seed(s.ctx.repo, UID, '笔记', TITLE, BODY);
    const spy = vi
      .spyOn(s.ctx.repo, 'insertEvents')
      .mockRejectedValue(new Error(`event down ${BODY} ${TITLE}.md`));
    try {
      const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
      await s.flush();
      expect(await s.jobs.get(UID, created.id)).toMatchObject({
        status: 'succeeded',
        error: null,
        storage_path: `${UID}/${created.id}.zip`,
      });
      expect([...s.quota.rows.values()][0]?.status).toBe('settled');
      expect(s.storage.objects.has(`${UID}/${created.id}.zip`)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      const written = JSON.stringify(spy.mock.calls);
      expect(written).not.toContain(BODY);
      expect(written).not.toContain(TITLE);
      expect(s.ctx.repo.events).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('上传失败且埋点抛错时任务仍 failed，配额仍释放', async () => {
    const s = setup(1);
    await seed(s.ctx.repo, UID, '笔记', TITLE, BODY);
    s.storage.failUpload = true;
    const spy = vi.spyOn(s.ctx.repo, 'insertEvents').mockRejectedValue(new Error('event down'));
    try {
      const failed = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
      await s.flush();
      expect(await s.jobs.get(UID, failed.id)).toMatchObject({
        status: 'failed',
        error: 'export_failed',
      });
      expect([...s.quota.rows.values()][0]?.status).toBe('released');
      expect(spy).toHaveBeenCalledTimes(1);
      const again = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
      expect(again.id).not.toBe(failed.id);
    } finally {
      spy.mockRestore();
    }
  });

  it('EXPORT_EMPTY 不建任务，也不写 export_md', async () => {
    const s = setup();
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toMatchObject({
      status: 422,
      code: 'EXPORT_EMPTY',
    });
    expect(s.jobs.rows.size).toBe(0);
    expect(s.quota.rows.size).toBe(0);
    expect(s.tasks).toHaveLength(0);
    expect(exportEvents(s.ctx)).toEqual([]);

    await seed(s.ctx.repo, UID, '有', '留下', BODY);
    const empty = await s.ctx.repo.insertSpace({
      user_id: UID,
      name: '空',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 1,
      is_system: false,
    });
    await expect(
      createExport(s.ctx, { scope: 'space', space_id: empty.id }, s.schedule, s.ports),
    ).rejects.toMatchObject({ status: 422, code: 'EXPORT_EMPTY' });
    expect(s.tasks).toHaveLength(0);
    expect(exportEvents(s.ctx)).toEqual([]);
  });
});
