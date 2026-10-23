import { beforeEach, describe, expect, it } from 'vitest';
import * as spaces from '@/app/api/v1/spaces/route';
import * as space from '@/app/api/v1/spaces/[spaceId]/route';
import * as cats from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as order from '@/app/api/v1/spaces/[spaceId]/categories/order/route';
import * as cat from '@/app/api/v1/categories/[categoryId]/route';
import { ROLE_TEMPLATES } from '@/server/kb/role-templates';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { U1, U2, call, setup } from './l3-helpers';

let repo: MemoryRepo;
beforeEach(() => {
  repo = setup();
});

const mkSpace = async (name: string, user = U1) =>
  (await call(spaces.POST, 'POST', { user, body: { name } })).body!;
const mkCat = async (spaceId: string, name: string) =>
  (await call(cats.POST, 'POST', { body: { name }, params: { spaceId } })).body!;
const mkEntry = (spaceId: string, categoryId: string) =>
  repo.insertEntry({
    user_id: U1,
    space_id: spaceId,
    category_id: categoryId,
    title: 't',
    question: null,
    key_points: [],
    content_md: null,
    tags: [],
    difficulty: null,
    source_type: 'manual',
    source_ref_id: null,
    status: 'active',
  });

describe('BE-4 空间', () => {
  it('新建 201，列表只含本人空间并带 entry_count', async () => {
    const s = await mkSpace('数据仓库');
    await mkSpace('别人的', U2);
    const c = await mkCat(s.id, 'Hive');
    await mkEntry(s.id, c.id);
    const r = await call(spaces.GET, 'GET');
    expect(r.body).toEqual([
      expect.objectContaining({
        name: '数据仓库',
        type: 'custom',
        is_system: false,
        entry_count: 1,
      }),
    ]);
  });
  it('AC-04-1 同名空间 409 CONFLICT_NAME_EXISTS；软删除后可重名', async () => {
    const s = await mkSpace('数据仓库');
    const r = await call(spaces.POST, 'POST', { body: { name: '数据仓库' } });
    expect([r.status, r.body!.error.code]).toEqual([409, 'CONFLICT_NAME_EXISTS']);
    await call(space.DELETE, 'DELETE', {
      body: { confirm_name: '数据仓库' },
      params: { spaceId: s.id },
    });
    expect((await call(spaces.POST, 'POST', { body: { name: '数据仓库' } })).status).toBe(201);
  });
  it('AC-04-3 已有 20 个空间再建 409 LIMIT_EXCEEDED {resource: space, limit: 20}', async () => {
    for (let i = 0; i < 20; i++) await mkSpace(`s${i}`);
    const r = await call(spaces.POST, 'POST', { body: { name: 's20' } });
    expect([r.status, r.body!.error.code, r.body!.error.details]).toEqual([
      409,
      'LIMIT_EXCEEDED',
      { resource: 'space', limit: 20 },
    ]);
  });
  it('名字为空或超 20 字 400', async () => {
    expect((await call(spaces.POST, 'POST', { body: { name: '' } })).status).toBe(400);
    expect((await call(spaces.POST, 'POST', { body: { name: '字'.repeat(21) } })).status).toBe(400);
  });
  it('AC-04-4 读书系统空间不可删（403），可重命名', async () => {
    const r = await repo.insertSpace({
      user_id: U1,
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: true,
    });
    const del = await call(space.DELETE, 'DELETE', {
      body: { confirm_name: '读书' },
      params: { spaceId: r.id },
    });
    expect([del.status, del.body!.error.code]).toEqual([403, 'FORBIDDEN']);
    const ren = await call(space.PATCH, 'PATCH', {
      body: { name: '我的书房' },
      params: { spaceId: r.id },
    });
    expect([ren.status, ren.body!.name, ren.body!.type]).toEqual([200, '我的书房', 'reading']);
  });
  it('AC-04-6 删除空间输入名不对 400；正确则 204 且级联软删', async () => {
    const s = await mkSpace('A');
    const c = await mkCat(s.id, 'c');
    await mkEntry(s.id, c.id);
    expect(
      (
        await call(space.DELETE, 'DELETE', {
          body: { confirm_name: 'B' },
          params: { spaceId: s.id },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(space.DELETE, 'DELETE', {
          body: { confirm_name: 'A' },
          params: { spaceId: s.id },
        })
      ).status,
    ).toBe(204);
    expect(await repo.countEntries(U1, {})).toBe(0);
  });
  it('他人空间一律 404（不透露存在）', async () => {
    const s = await mkSpace('他人', U2);
    expect(
      (await call(space.PATCH, 'PATCH', { body: { name: 'x' }, params: { spaceId: s.id } })).status,
    ).toBe(404);
    expect((await call(cats.GET, 'GET', { params: { spaceId: s.id } })).status).toBe(404);
    expect((await call(cats.GET, 'GET', { params: { spaceId: 'not-uuid' } })).status).toBe(400);
  });
});

describe('BE-4 分类', () => {
  it('同空间重名 409；不同空间可同名；超 50 个 409 LIMIT_EXCEEDED {category, 50}', async () => {
    const a = await mkSpace('A');
    const b = await mkSpace('B');
    await mkCat(a.id, 'Hive');
    expect(
      (await call(cats.POST, 'POST', { body: { name: 'Hive' }, params: { spaceId: a.id } })).body!
        .error.code,
    ).toBe('CONFLICT_NAME_EXISTS');
    expect(
      (await call(cats.POST, 'POST', { body: { name: 'Hive' }, params: { spaceId: b.id } })).status,
    ).toBe(201);
    for (let i = 1; i < 50; i++) await mkCat(a.id, `c${i}`);
    const r = await call(cats.POST, 'POST', { body: { name: 'c50' }, params: { spaceId: a.id } });
    expect([r.status, r.body!.error.details]).toEqual([409, { resource: 'category', limit: 50 }]);
  });
  it('AC-04-5 拖拽排序保存后列表顺序保持；ID 集合不一致 400', async () => {
    const s = await mkSpace('A');
    const [x, y, z] = [await mkCat(s.id, 'x'), await mkCat(s.id, 'y'), await mkCat(s.id, 'z')];
    expect(
      (
        await call(order.PUT, 'PUT', {
          body: { category_ids: [z.id, x.id, y.id] },
          params: { spaceId: s.id },
        })
      ).status,
    ).toBe(204);
    expect(
      (await call(cats.GET, 'GET', { params: { spaceId: s.id } })).body!.map(
        (c: { name: string }) => c.name,
      ),
    ).toEqual(['z', 'x', 'y']);
    expect(
      (
        await call(order.PUT, 'PUT', {
          body: { category_ids: [z.id, x.id] },
          params: { spaceId: s.id },
        })
      ).status,
    ).toBe(400);
  });
  it('重命名：重名 409，他人分类 404', async () => {
    const s = await mkSpace('A');
    const x = await mkCat(s.id, 'x');
    await mkCat(s.id, 'y');
    expect(
      (await call(cat.PATCH, 'PATCH', { body: { name: 'y' }, params: { categoryId: x.id } }))
        .status,
    ).toBe(409);
    expect(
      (await call(cat.PATCH, 'PATCH', { body: { name: 'w' }, params: { categoryId: x.id } })).body!
        .name,
    ).toBe('w');
    expect(
      (
        await call(cat.PATCH, 'PATCH', {
          user: U2,
          body: { name: 'v' },
          params: { categoryId: x.id },
        })
      ).status,
    ).toBe(404);
  });
  it('空分类不传 mode 直接删 204', async () => {
    const s = await mkSpace('A');
    const x = await mkCat(s.id, 'x');
    expect((await call(cat.DELETE, 'DELETE', { params: { categoryId: x.id } })).status).toBe(204);
  });
  it('AC-04-2 有条目未传 mode → 409 STATE_CONFLICT {mode_required, entry_count}', async () => {
    const s = await mkSpace('A');
    const x = await mkCat(s.id, 'x');
    for (let i = 0; i < 3; i++) await mkEntry(s.id, x.id);
    const r = await call(cat.DELETE, 'DELETE', { params: { categoryId: x.id } });
    expect([r.status, r.body!.error.code, r.body!.error.details]).toEqual([
      409,
      'STATE_CONFLICT',
      { reason: 'mode_required', entry_count: 3 },
    ]);
  });
  it('mode=move：缺 target 或 target=自身 400；他空间/他人/已删 404；成功后条目移走', async () => {
    const s = await mkSpace('A');
    const o = await mkSpace('B');
    const x = await mkCat(s.id, 'x');
    const y = await mkCat(s.id, 'y');
    const other = await mkCat(o.id, 'o');
    await mkEntry(s.id, x.id);
    const del = (body: unknown) =>
      call(cat.DELETE, 'DELETE', { body, params: { categoryId: x.id } });
    expect((await del({ mode: 'move' })).status).toBe(400);
    expect((await del({ mode: 'move', target_category_id: x.id })).status).toBe(400);
    expect((await del({ mode: 'move', target_category_id: other.id })).status).toBe(404);
    expect((await del({ mode: 'bogus' })).status).toBe(400);
    expect((await del({ mode: 'move', target_category_id: y.id })).status).toBe(204);
    expect(await repo.countEntries(U1, { categoryId: y.id })).toBe(1);
  });
  it('mode=delete_all 一起软删条目', async () => {
    const s = await mkSpace('A');
    const x = await mkCat(s.id, 'x');
    await mkEntry(s.id, x.id);
    expect(
      (
        await call(cat.DELETE, 'DELETE', {
          body: { mode: 'delete_all' },
          params: { categoryId: x.id },
        })
      ).status,
    ).toBe(204);
    expect(await repo.countEntries(U1, {})).toBe(0);
  });
});

describe('岗位模板 shared/role-templates.json', () => {
  it('AC-03-3 三个岗位默认分类数 8/7/7，名称 1–20 字且不重复', () => {
    expect(ROLE_TEMPLATES.map((t) => [t.role_key, t.categories.length])).toEqual([
      ['bigdata', 8],
      ['data_dev', 7],
      ['dw', 7],
    ]);
    expect(ROLE_TEMPLATES[2].categories).toContain('OLAP（ClickHouse）');
    for (const t of ROLE_TEMPLATES) {
      expect(new Set(t.categories).size).toBe(t.categories.length);
      for (const n of t.categories) expect([...n].length).toBeLessThanOrEqual(20);
    }
  });
});
