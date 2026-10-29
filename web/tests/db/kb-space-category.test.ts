import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { systemClock, type Ctx } from '@/server/kb/context';
import { composeRepo, SupabaseCoreRepo, SupabaseEntriesRepo } from '@/server/kb/repo/supabase';
import { UniqueViolation } from '@/server/kb/repo/types';
import { createCategory, createSpace, renameCategory } from '@/server/kb/services/spaces';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：SupabaseCoreRepo 建/改/软删空间、分类重名、排序、迁移、上限，以及用户 B 的 RLS。
 * 同名冲突在库里是 23505，服务层转成 CONFLICT_NAME_EXISTS（界面 key 为 category.name_exists）。
 * 空间 20、分类 50 的上限在服务层用 listSpaces / listCategories 拒绝。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户（级联删掉其行）。
 */
const opened = gate();

function coreOf(client: SupabaseClient, admin: SupabaseClient) {
  return new SupabaseCoreRepo(client, admin);
}
function entriesOf(client: SupabaseClient, admin: SupabaseClient) {
  return new SupabaseEntriesRepo(client, admin);
}
function ctxOf(userId: string, client: SupabaseClient, admin: SupabaseClient): Ctx {
  return {
    repo: composeRepo(entriesOf(client, admin), coreOf(client, admin)),
    clock: systemClock,
    userId,
    embedder: { model: 'unused', embed: () => Promise.reject(new Error('unused')) },
    llm: {
      chat: () => Promise.reject(new Error('unused')),
      stream: async function* () {
        throw new Error('unused');
      },
    },
    rateLimit: () => Promise.resolve({ ok: true, retryAfterSec: 0 }),
  };
}
function spaceInput(userId: string, name: string, sort: number, isSystem = false) {
  return {
    user_id: userId,
    name,
    type: isSystem ? ('reading' as const) : ('custom' as const),
    role_key: null,
    description: null,
    icon: null,
    sort,
    is_system: isSystem,
  };
}
function categoryInput(userId: string, spaceId: string, name: string, sort: number) {
  return { user_id: userId, space_id: spaceId, parent_id: null, name, sort };
}
function entryInput(userId: string, spaceId: string, categoryId: string, title: string) {
  return {
    user_id: userId,
    space_id: spaceId,
    category_id: categoryId,
    title,
    question: null,
    key_points: [] as string[],
    content_md: null,
    tags: [] as string[],
    difficulty: null,
    source_type: 'manual' as const,
    source_ref_id: null,
    status: 'draft' as const,
  };
}
async function stamp(admin: SupabaseClient, table: 'space' | 'category' | 'entry', id: string) {
  const row = await admin.from(table).select('deleted_at').eq('id', id).single();
  if (row.error) throw new Error(`read ${table} ${row.error.code ?? 'failed'}`);
  return row.data.deleted_at as string | null;
}
async function dropEvents(admin: SupabaseClient, userId: string) {
  const row = await admin.from('event').delete().eq('user_id', userId);
  if (row.error) throw new Error(`event ${row.error.code ?? 'failed'}`);
}
async function denied(
  actor: SupabaseClient,
  admin: SupabaseClient,
  table: 'space' | 'category',
  id: string,
  patch: Record<string, unknown>,
  insert: Record<string, unknown>,
  value: string,
) {
  const read = await actor.from(table).select('id').eq('id', id);
  const updated = await actor.from(table).update(patch).eq('id', id).select('id');
  const removed = await actor.from(table).delete().eq('id', id).select('id');
  const inserted = await actor.from(table).insert(insert).select('id');
  expect(read.error ?? updated.error ?? removed.error, table).toBeNull();
  expect([read.data, updated.data, removed.data], table).toEqual([[], [], []]);
  expect(inserted.error?.code, table).toBe('42501');
  const kept = await admin.from(table).select('name').eq('id', id).single();
  expect(kept.error, table).toBeNull();
  expect(kept.data?.name, table).toBe(value);
}

describe('空间与分类真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('建改软删空间后，分类和条目不可见，系统空间拒绝删除', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const core = coreOf(a.client, admin);
      const entries = entriesOf(a.client, admin);
      const kept = await core.insertSpace(spaceInput(a.id, '旁边', 1));
      const created = await core.insertSpace(spaceInput(a.id, '仓库', 0));
      await expect(core.insertSpace(spaceInput(a.id, '仓库', 2))).rejects.toBeInstanceOf(
        UniqueViolation,
      );
      const edited = await core.updateSpace(a.id, created.id, {
        name: '改过',
        description: '说明',
      });
      expect(edited).toMatchObject({ id: created.id, name: '改过', description: '说明', sort: 0 });
      await expect(core.updateSpace(a.id, kept.id, { name: '改过' })).rejects.toBeInstanceOf(
        UniqueViolation,
      );
      const cat = await core.insertCategory(categoryInput(a.id, created.id, '默认', 0));
      const entry = await entries.insertEntry(entryInput(a.id, created.id, cat.id, '一条'));
      const system = await core.insertSpace(spaceInput(a.id, '读书', 2, true));
      const sysCat = await core.insertCategory(categoryInput(a.id, system.id, '摘录', 0));
      const sysEntry = await entries.insertEntry(entryInput(a.id, system.id, sysCat.id, '一句'));
      await expect(core.softDeleteSpace(a.id, system.id)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await core.getSpace(a.id, system.id)).toMatchObject({ name: '读书', is_system: true });
      expect(await core.listCategories(a.id, system.id)).toEqual([
        expect.objectContaining({ id: sysCat.id }),
      ]);
      expect(await entries.countEntries(a.id, { spaceId: system.id })).toBe(1);
      expect(await entries.getEntry(a.id, sysEntry.id)).toMatchObject({ title: '一句' });

      await core.softDeleteSpace(a.id, created.id);
      expect(await core.getSpace(a.id, created.id)).toBeNull();
      expect((await core.listSpaces(a.id)).map((row) => row.id)).toEqual([kept.id, system.id]);
      expect(await core.listCategories(a.id, created.id)).toEqual([]);
      expect(await core.getCategory(a.id, cat.id)).toBeNull();
      expect(await entries.countEntries(a.id, { spaceId: created.id })).toBe(0);
      expect(await entries.countEntries(a.id, { categoryId: cat.id })).toBe(0);
      expect(
        await entries.listEntries(a.id, { sort: 'updated_desc', limit: 20, space_id: created.id }),
      ).toEqual([]);
      expect(await entries.getEntry(a.id, entry.id)).toBeNull();
      expect(await stamp(admin, 'space', created.id)).toBeTruthy();
      expect(await stamp(admin, 'category', cat.id)).toBeTruthy();
      expect(await stamp(admin, 'entry', entry.id)).toBeTruthy();
      expect(await stamp(admin, 'space', system.id)).toBeNull();
      const reused = await core.insertSpace(spaceInput(a.id, '改过', 3));
      expect(reused.id).not.toBe(created.id);
      expect(await core.getSpace(a.id, kept.id)).toMatchObject({ name: '旁边', deleted_at: null });
    });
  }, 60_000);

  it('分类同名是 UniqueViolation，服务层拒绝为 CONFLICT_NAME_EXISTS（category.name_exists）', async () => {
    await withUsers(db, async ({ admin, a }) => {
      try {
        const core = coreOf(a.client, admin);
        const space = await core.insertSpace(spaceInput(a.id, '数仓', 0));
        const other = await core.insertSpace(spaceInput(a.id, '另一个', 1));
        const first = await core.insertCategory(categoryInput(a.id, space.id, '模型', 0));
        const second = await core.insertCategory(categoryInput(a.id, space.id, '口径', 1));
        const elsewhere = await core.insertCategory(categoryInput(a.id, other.id, '模型', 0));
        expect(elsewhere.space_id).toBe(other.id);
        await expect(
          core.insertCategory(categoryInput(a.id, space.id, '模型', 2)),
        ).rejects.toBeInstanceOf(UniqueViolation);
        await expect(core.updateCategory(a.id, second.id, { name: '模型' })).rejects.toBeInstanceOf(
          UniqueViolation,
        );
        const ctx = ctxOf(a.id, a.client, admin);
        await expect(createCategory(ctx, space.id, { name: '模型' })).rejects.toMatchObject({
          code: 'CONFLICT_NAME_EXISTS',
          message: '名称已存在',
        });
        await expect(renameCategory(ctx, second.id, { name: '模型' })).rejects.toMatchObject({
          code: 'CONFLICT_NAME_EXISTS',
          message: '名称已存在',
        });
        expect((await core.listCategories(a.id, space.id)).map((row) => row.name)).toEqual([
          '模型',
          '口径',
        ]);
        await core.softDeleteCategory(a.id, first.id);
        expect(await core.getCategory(a.id, first.id)).toBeNull();
        const reused = await core.insertCategory(categoryInput(a.id, space.id, '模型', 2));
        expect(reused.id).not.toBe(first.id);
        expect(await stamp(admin, 'category', first.id)).toBeTruthy();
      } finally {
        await dropEvents(admin, a.id);
      }
    });
  }, 60_000);

  it('category_reorder 把顺序写进 sort，集合不一致则拒绝且不改', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const core = coreOf(a.client, admin);
      const space = await core.insertSpace(spaceInput(a.id, '排序', 0));
      const jia = await core.insertCategory(categoryInput(a.id, space.id, '甲', 0));
      const yi = await core.insertCategory(categoryInput(a.id, space.id, '乙', 1));
      const bing = await core.insertCategory(categoryInput(a.id, space.id, '丙', 2));
      const order = [bing.id, jia.id, yi.id];
      expect(await core.reorderCategories(a.id, space.id, order)).toBe(true);
      expect((await core.listCategories(a.id, space.id)).map((row) => row.id)).toEqual(order);
      const stored = await admin.from('category').select('id,sort').in('id', order);
      if (stored.error || !stored.data) throw new Error(`sort ${stored.error?.code ?? 'failed'}`);
      const sortOf = new Map(stored.data.map((row) => [row.id as string, row.sort as number]));
      expect(order.map((id) => sortOf.get(id))).toEqual([0, 1, 2]);
      await expect(core.reorderCategories(a.id, space.id, [bing.id, jia.id])).rejects.toMatchObject(
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'category_ids', reason: 'must_match_space_categories' },
        },
      );
      expect((await core.listCategories(a.id, space.id)).map((row) => row.id)).toEqual(order);
    });
  }, 60_000);

  it('category_delete_move 把未删条目迁到目标分类，计数正确', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const core = coreOf(a.client, admin);
      const entries = entriesOf(a.client, admin);
      const space = await core.insertSpace(spaceInput(a.id, '迁移', 0));
      const source = await core.insertCategory(categoryInput(a.id, space.id, '源', 0));
      const target = await core.insertCategory(categoryInput(a.id, space.id, '目标', 1));
      const stay = await entries.insertEntry(entryInput(a.id, space.id, target.id, '留'));
      const moving = [];
      for (const title of ['迁一', '迁二', '迁三']) {
        moving.push(await entries.insertEntry(entryInput(a.id, space.id, source.id, title)));
      }
      const gone = await entries.insertEntry(entryInput(a.id, space.id, source.id, '已删'));
      expect(await entries.softDeleteEntry(a.id, gone.id)).toBe(true);
      expect(await entries.countEntries(a.id, { categoryId: source.id })).toBe(3);
      expect(await entries.countEntries(a.id, { categoryId: target.id })).toBe(1);
      await core.moveEntries(a.id, source.id, target.id);
      expect(await entries.countEntries(a.id, { categoryId: source.id })).toBe(0);
      expect(await entries.countEntries(a.id, { categoryId: target.id })).toBe(4);
      expect(await entries.countEntries(a.id, { spaceId: space.id })).toBe(4);
      expect(await core.getCategory(a.id, source.id)).toBeNull();
      expect(await core.getCategory(a.id, target.id)).toMatchObject({ name: '目标' });
      expect((await core.listCategories(a.id, space.id)).map((row) => row.id)).toEqual([target.id]);
      const listed = await entries.listEntries(a.id, {
        sort: 'updated_desc',
        limit: 20,
        category_id: target.id,
      });
      expect(listed.map((row) => row.id).sort()).toEqual(
        [stay.id, ...moving.map((row) => row.id)].sort(),
      );
      const hidden = await admin.from('entry').select('category_id').eq('id', gone.id).single();
      if (hidden.error || !hidden.data) throw new Error(`entry ${hidden.error?.code ?? 'failed'}`);
      expect(hidden.data.category_id).toBe(source.id);
      expect(await stamp(admin, 'category', source.id)).toBeTruthy();
      expect(await stamp(admin, 'category', target.id)).toBeNull();
      await expect(core.moveEntries(a.id, source.id, target.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  }, 60_000);

  it('第 21 个空间和第 51 个分类被拒绝，别的用户和空间仍可新建', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      try {
        const core = coreOf(a.client, admin);
        const spaces = [];
        for (let i = 0; i < 20; i += 1)
          spaces.push(await core.insertSpace(spaceInput(a.id, `空${i}`, i)));
        const ctx = ctxOf(a.id, a.client, admin);
        await expect(createSpace(ctx, { name: '再来', type: 'custom' })).rejects.toMatchObject({
          code: 'LIMIT_EXCEEDED',
          details: { resource: 'space', limit: 20 },
        });
        expect(await core.listSpaces(a.id)).toHaveLength(20);
        const foreign = await coreOf(b.client, admin).insertSpace(spaceInput(b.id, '空0', 0));
        expect(foreign.user_id).toBe(b.id);
        const full = spaces[0];
        const room = spaces[1];
        if (!full || !room) throw new Error('spaces missing');
        for (let i = 0; i < 50; i += 1) {
          await core.insertCategory(categoryInput(a.id, full.id, `类${i}`, i));
        }
        await expect(createCategory(ctx, full.id, { name: '再类' })).rejects.toMatchObject({
          code: 'LIMIT_EXCEEDED',
          details: { resource: 'category', limit: 50 },
        });
        expect(await core.listCategories(a.id, full.id)).toHaveLength(50);
        const extra = await core.insertCategory(categoryInput(a.id, room.id, '类0', 0));
        expect(extra.space_id).toBe(room.id);
        expect(await core.listSpaces(a.id)).toHaveLength(20);
      } finally {
        await dropEvents(admin, a.id);
        await dropEvents(admin, b.id);
      }
    });
  }, 180_000);

  it('用户 B 的 JWT 对 A 的空间和分类读改删都被拒绝', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const owner = coreOf(a.client, admin);
      const other = coreOf(b.client, admin);
      const entries = entriesOf(a.client, admin);
      const space = await owner.insertSpace(spaceInput(a.id, '私有', 0));
      const first = await owner.insertCategory(categoryInput(a.id, space.id, '甲', 0));
      const second = await owner.insertCategory(categoryInput(a.id, space.id, '乙', 1));
      const entry = await entries.insertEntry(entryInput(a.id, space.id, first.id, '秘密'));
      expect(await other.listSpaces(a.id)).toEqual([]);
      expect(await other.listSpaces(b.id)).toEqual([]);
      expect(await other.getSpace(a.id, space.id)).toBeNull();
      expect(await other.getSpace(b.id, space.id)).toBeNull();
      expect(await other.listCategories(a.id, space.id)).toEqual([]);
      expect(await other.getCategory(a.id, first.id)).toBeNull();
      expect(await other.getCategory(b.id, first.id)).toBeNull();
      await expect(other.updateSpace(a.id, space.id, { name: '被改' })).rejects.toThrow(
        /^db error /,
      );
      await expect(other.updateCategory(a.id, first.id, { name: '被改' })).rejects.toThrow(
        /^db error /,
      );
      await expect(other.insertSpace(spaceInput(a.id, '偷空间', 0))).rejects.toThrow(
        /^db error 42501$/,
      );
      await expect(other.insertCategory(categoryInput(a.id, space.id, '偷类', 0))).rejects.toThrow(
        /^db error 42501$/,
      );
      await expect(other.softDeleteSpace(a.id, space.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await other.softDeleteCategory(a.id, first.id);
      await expect(
        other.reorderCategories(a.id, space.id, [second.id, first.id]),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(other.moveEntries(a.id, first.id, second.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await denied(
        b.client,
        admin,
        'space',
        space.id,
        { name: '被改' },
        { user_id: a.id, name: '偷空间', type: 'custom' },
        '私有',
      );
      await denied(
        b.client,
        admin,
        'category',
        first.id,
        { name: '被改' },
        { user_id: a.id, space_id: space.id, name: '偷类' },
        '甲',
      );
      expect(await owner.getSpace(a.id, space.id)).toMatchObject({
        name: '私有',
        deleted_at: null,
      });
      expect((await owner.listCategories(a.id, space.id)).map((row) => row.id)).toEqual([
        first.id,
        second.id,
      ]);
      expect(await entries.getEntry(a.id, entry.id)).toMatchObject({
        category_id: first.id,
        title: '秘密',
      });
      expect(await entries.countEntries(a.id, { categoryId: first.id })).toBe(1);
    });
  }, 60_000);
});
