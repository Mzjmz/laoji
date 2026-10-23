import { describe, expect, it } from 'vitest';
import {
  MAX_CATEGORIES,
  MAX_SPACES,
  createCategory,
  createSpace,
  deleteCategory,
  deleteSpace,
  listCategories,
  listSpaces,
  renameCategory,
  reorderCategories,
  updateSpace,
} from '@/server/kb/services/spaces';
import { OTHER, err, memCtx } from './helpers';

const NOPE = '33333333-3333-4333-8333-333333333333';

async function setup() {
  const ctx = memCtx();
  const sp = await createSpace(ctx, { name: ' 数据开发 ' });
  const a = await createCategory(ctx, sp.id, { name: 'A' });
  const b = await createCategory(ctx, sp.id, { name: 'B' });
  return { ctx, sp, a, b };
}
async function addEntry(ctx: ReturnType<typeof memCtx>, spaceId: string, categoryId: string) {
  return ctx.repo.insertEntry({
    user_id: ctx.userId,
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
}

describe('spaces', () => {
  it('创建：名称 trim，entry_count=0；重名 409 CONFLICT_NAME_EXISTS', async () => {
    const { ctx, sp } = await setup();
    expect(sp).toMatchObject({
      name: '数据开发',
      type: 'custom',
      is_system: false,
      entry_count: 0,
    });
    expect(await err(createSpace(ctx, { name: '数据开发' }))).toMatchObject({
      code: 'CONFLICT_NAME_EXISTS',
      status: 409,
    });
  });
  it('格式错误 400；超上限 409 LIMIT_EXCEEDED {resource, limit}', async () => {
    const ctx = memCtx();
    expect((await err(createSpace(ctx, { name: '' }))).status).toBe(400);
    for (let i = 0; i < MAX_SPACES; i++) await createSpace(ctx, { name: `s${i}` });
    // 架构师裁定：空间超限 409 LIMIT_EXCEEDED，details 只有 {resource, limit}，不加 key。
    expect(await err(createSpace(ctx, { name: 'x' }))).toEqual({
      code: 'LIMIT_EXCEEDED',
      status: 409,
      details: { resource: 'space', limit: MAX_SPACES },
    });
  });
  it('他人空间 / 不存在 → 404', async () => {
    const { ctx, sp } = await setup();
    const other = memCtx(ctx.repo, OTHER);
    expect((await err(updateSpace(other, sp.id, { name: 'x' }))).status).toBe(404);
    expect((await err(updateSpace(ctx, NOPE, { name: 'x' }))).status).toBe(404);
    expect(await listSpaces(other)).toEqual([]);
  });
  it('系统空间只能改名，不可删除', async () => {
    const ctx = memCtx();
    const s = await ctx.repo.insertSpace({
      user_id: ctx.userId,
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: true,
    });
    expect((await updateSpace(ctx, s.id, { name: '阅读' })).name).toBe('阅读');
    expect((await err(updateSpace(ctx, s.id, { name: '阅读', icon: 'x' }))).code).toBe('FORBIDDEN');
    expect((await err(deleteSpace(ctx, s.id, { confirm_name: '阅读' }))).code).toBe('FORBIDDEN');
  });
  it('删除需 confirm_name 一致', async () => {
    const { ctx, sp } = await setup();
    expect((await err(deleteSpace(ctx, sp.id, { confirm_name: 'x' }))).status).toBe(400);
    await deleteSpace(ctx, sp.id, { confirm_name: '数据开发' });
    expect(await listSpaces(ctx)).toEqual([]);
  });
});

describe('categories', () => {
  it('创建按 sort 递增；超 MAX_CATEGORIES → LIMIT_EXCEEDED', async () => {
    const { ctx, sp } = await setup();
    expect((await listCategories(ctx, sp.id)).map((c) => [c.name, c.sort])).toEqual([
      ['A', 0],
      ['B', 1],
    ]);
    for (let i = 2; i < MAX_CATEGORIES; i++) await createCategory(ctx, sp.id, { name: `c${i}` });
    expect((await err(createCategory(ctx, sp.id, { name: 'z' }))).details).toEqual({
      resource: 'category',
      limit: MAX_CATEGORIES,
    });
  });
  it('重命名重名 → 409', async () => {
    const { ctx, a } = await setup();
    expect((await err(renameCategory(ctx, a.id, { name: 'B' }))).code).toBe('CONFLICT_NAME_EXISTS');
  });
  it('排序：必须是全部分类的排列，否则 400', async () => {
    const { ctx, sp, a, b } = await setup();
    expect((await err(reorderCategories(ctx, sp.id, { category_ids: [a.id] }))).status).toBe(400);
    await reorderCategories(ctx, sp.id, { category_ids: [b.id, a.id] });
    expect((await listCategories(ctx, sp.id)).map((c) => c.name)).toEqual(['B', 'A']);
  });
  it('删除：有条目未传 mode → 409 mode_required；空分类直接删', async () => {
    const { ctx, sp, a, b } = await setup();
    await addEntry(ctx, sp.id, a.id);
    // 架构师裁定：分类非空且未带 mode → 409，reason=mode_required。
    expect(await err(deleteCategory(ctx, a.id, {}))).toEqual({
      code: 'STATE_CONFLICT',
      status: 409,
      details: { reason: 'mode_required', entry_count: 1 },
    });
    await deleteCategory(ctx, b.id, {});
    expect((await listCategories(ctx, sp.id)).map((c) => c.name)).toEqual(['A']);
  });
  it('删除 mode=move：目标=自身 400；目标不存在 404；成功后词条迁移', async () => {
    const { ctx, sp, a, b } = await setup();
    const e = await addEntry(ctx, sp.id, a.id);
    const mv = (target: string) =>
      deleteCategory(ctx, a.id, { mode: 'move', target_category_id: target });
    expect((await err(mv(a.id))).status).toBe(400);
    expect((await err(mv(NOPE))).status).toBe(404);
    await mv(b.id);
    expect((await ctx.repo.getEntry(ctx.userId, e.id))?.category_id).toBe(b.id);
    expect((await listCategories(ctx, sp.id)).find((c) => c.id === b.id)?.entry_count).toBe(1);
  });
  it('删除 mode=delete_all：词条一并软删', async () => {
    const { ctx, sp, a } = await setup();
    const e = await addEntry(ctx, sp.id, a.id);
    await deleteCategory(ctx, a.id, { mode: 'delete_all' });
    expect(await ctx.repo.getEntry(ctx.userId, e.id)).toBeNull();
  });
});
