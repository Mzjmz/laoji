import { beforeEach, describe, expect, it } from 'vitest';
import * as entries from '@/app/api/v1/entries/route';
import * as entry from '@/app/api/v1/entries/[entryId]/route';
import { makeExcerpt } from '@/server/kb/services/entries';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { U1, U2, call, setup } from './l3-helpers';

let repo: MemoryRepo;
let sid: string;
let cid: string;
let cid2: string;
beforeEach(async () => {
  repo = setup();
  sid = (
    await repo.insertSpace({
      user_id: U1,
      name: 'A',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    })
  ).id;
  cid = (
    await repo.insertCategory({ user_id: U1, space_id: sid, parent_id: null, name: 'x', sort: 0 })
  ).id;
  cid2 = (
    await repo.insertCategory({ user_id: U1, space_id: sid, parent_id: null, name: 'y', sort: 1 })
  ).id;
});
const create = (body: Record<string, unknown>, user = U1) =>
  call(entries.POST, 'POST', { user, body: { space_id: sid, category_id: cid, ...body } });

describe('BE-4 条目 CRUD', () => {
  it('新建 201：默认 draft/manual/version 1/embedding pending，带 excerpt', async () => {
    const r = await create({ title: '数据倾斜', content_md: '# 标题\n**加粗**内容' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      title: '数据倾斜',
      status: 'draft',
      source_type: 'manual',
      version: 1,
      embedding_status: 'pending',
      excerpt: '标题 加粗内容',
    });
  });
  it('AC-05-1 标题为空 400；字段超长 400', async () => {
    expect((await create({ title: '' })).status).toBe(400);
    expect((await create({})).status).toBe(400);
    expect((await create({ title: 't', tags: Array(11).fill('a') })).status).toBe(400);
    expect((await create({ title: 't', tags: ['十一个字的标签名称啊啊'] })).status).toBe(400);
    expect((await create({ title: 't', key_points: ['k'.repeat(101)] })).status).toBe(400);
    expect((await create({ title: 't', source_type: 'interview' })).status).toBe(400);
  });
  it('分类不属于该空间或他人分类 400', async () => {
    const other = (
      await repo.insertSpace({
        user_id: U1,
        name: 'B',
        type: 'custom',
        role_key: null,
        description: null,
        icon: null,
        sort: 1,
        is_system: false,
      })
    ).id;
    expect(
      (
        await call(entries.POST, 'POST', {
          body: { space_id: other, category_id: cid, title: 't' },
        })
      ).status,
    ).toBe(400);
    expect((await create({ title: 't' }, U2)).status).toBe(400);
  });
  it('条目上限读 system_config.entries_max → 409 LIMIT_EXCEEDED {entry, limit}', async () => {
    repo.entriesMax = 2;
    await create({ title: 'a' });
    await create({ title: 'b' });
    const r = await create({ title: 'over' });
    expect([r.status, r.body!.error.code, r.body!.error.details]).toEqual([
      409,
      'LIMIT_EXCEEDED',
      { resource: 'entry', limit: 2 },
    ]);
  });
  it('entries_max 为 null 或读取失败时不限制', async () => {
    repo.countEntries = async () => 1_000_000;
    repo.entriesMax = null;
    expect((await create({ title: 'a' })).status).toBe(201);
    repo.getEntriesMax = async () => {
      throw new Error('db down');
    };
    expect((await create({ title: 'b' })).status).toBe(201);
  });
  it('详情返回 content_md；他人条目 404；删除后 404', async () => {
    const e = (await create({ title: 't', content_md: '全文' })).body!;
    expect((await call(entry.GET, 'GET', { params: { entryId: e.id } })).body!.content_md).toBe(
      '全文',
    );
    expect((await call(entry.GET, 'GET', { user: U2, params: { entryId: e.id } })).status).toBe(
      404,
    );
    expect(
      (await call(entry.DELETE, 'DELETE', { user: U2, params: { entryId: e.id } })).status,
    ).toBe(404);
    expect((await call(entry.DELETE, 'DELETE', { params: { entryId: e.id } })).status).toBe(204);
    expect((await call(entry.GET, 'GET', { params: { entryId: e.id } })).status).toBe(404);
  });
  it('PATCH 乐观锁：成功 version+1；旧 version → 409 STATE_CONFLICT {version_conflict, current_version}', async () => {
    const e = (await create({ title: 't' })).body!;
    const ok = await call(entry.PATCH, 'PATCH', {
      body: { version: 1, title: 't2', category_id: cid2 },
      params: { entryId: e.id },
    });
    expect([ok.status, ok.body!.version, ok.body!.category_id]).toEqual([200, 2, cid2]);
    const bad = await call(entry.PATCH, 'PATCH', {
      body: { version: 1, title: 't3' },
      params: { entryId: e.id },
    });
    expect([bad.status, bad.body!.error.code, bad.body!.error.details]).toEqual([
      409,
      'STATE_CONFLICT',
      { reason: 'version_conflict', current_version: 2 },
    ]);
    expect(
      (await call(entry.PATCH, 'PATCH', { body: { title: 'x' }, params: { entryId: e.id } }))
        .status,
    ).toBe(400);
  });
});

describe('BE-4 条目列表', () => {
  it('列表不返回 content_md，返回 excerpt；只含本人', async () => {
    await create({ title: 'a', content_md: 'x'.repeat(300) });
    await create({ title: 'u2' }, U2);
    const r = await call(entries.GET, 'GET');
    expect(r.body!.items).toHaveLength(1);
    expect(r.body!.items[0]).not.toHaveProperty('content_md');
    expect(r.body!.items[0].excerpt).toHaveLength(120);
  });
  it('筛选 category/tag/difficulty/status；非法参数 400', async () => {
    await create({ title: 'a', tags: ['sql'], difficulty: 'mid', status: 'active' });
    await call(entries.POST, 'POST', { body: { space_id: sid, category_id: cid2, title: 'b' } });
    const q = async (query: string) =>
      (await call(entries.GET, 'GET', { query })).body!.items.map(
        (e: { title: string }) => e.title,
      );
    expect(await q(`?category_id=${cid2}`)).toEqual(['b']);
    expect(await q('?tag=sql')).toEqual(['a']);
    expect(await q('?difficulty=mid&status=active')).toEqual(['a']);
    expect((await call(entries.GET, 'GET', { query: '?limit=51' })).status).toBe(400);
    expect((await call(entries.GET, 'GET', { query: '?sort=bad' })).status).toBe(400);
    expect((await call(entries.GET, 'GET', { query: '?cursor=zzz' })).status).toBe(400);
  });
  it('游标分页：title_asc 按页取完不重不漏', async () => {
    for (const t of ['e', 'c', 'a', 'd', 'b']) await create({ title: t });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?sort=title_asc&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const body: Record<string, any> = (await call(entries.GET, 'GET', { query })).body!; // eslint-disable-line @typescript-eslint/no-explicit-any -- 测试读取任意 JSON
      seen.push(...body.items.map((e: { title: string }) => e.title));
      cursor = body.next_cursor;
    } while (cursor);
    expect(seen).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('默认 updated_desc：最近修改在前', async () => {
    const a = (await create({ title: 'a' })).body!;
    await create({ title: 'b' });
    await call(entry.PATCH, 'PATCH', {
      body: { version: 1, title: 'a2' },
      params: { entryId: a.id },
    });
    expect((await call(entries.GET, 'GET')).body!.items[0].title).toBe('a2');
  });
});

describe('makeExcerpt', () => {
  it('去掉代码块、链接、列表符号，最多 120 字', () => {
    expect(makeExcerpt('- 第一点\n- [链接](http://x)\n```sql\nselect 1\n```\n> 引用')).toBe(
      '第一点 链接 引用',
    );
    expect(makeExcerpt(null)).toBe('');
    expect([...makeExcerpt('字'.repeat(200))]).toHaveLength(120);
  });
});
