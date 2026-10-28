import { HttpError, invalid, notFound } from '@/server/http/respond';
import type { Ctx } from '../context';
import type { CategoryRow, SpaceRow } from '../repo/types';
import { UniqueViolation } from '../repo/types';
import { asObject, oneOf, optStr, str, uuid } from '@/server/http/validate';
import { emitServerEvent } from './events';

export const MAX_SPACES = 20;
export const MAX_CATEGORIES = 50;

/** 超上限 409 LIMIT_EXCEEDED，details={resource, limit}（裁定 §7）。 */
export const limitExceeded = (
  resource: 'space' | 'category' | 'entry',
  limit: number,
  msg: string,
) => new HttpError('LIMIT_EXCEEDED', msg, { resource, limit });
const nameExists = () => new HttpError('CONFLICT_NAME_EXISTS', '名称已存在');

async function unique<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UniqueViolation) throw nameExists();
    throw e;
  }
}

async function toSpace(ctx: Ctx, s: SpaceRow) {
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    role_key: s.role_key,
    description: s.description,
    icon: s.icon,
    is_system: s.is_system,
    entry_count: await ctx.repo.countEntries(ctx.userId, { spaceId: s.id }),
    updated_at: s.updated_at,
  };
}
async function toCategory(ctx: Ctx, c: CategoryRow) {
  return {
    id: c.id,
    space_id: c.space_id,
    parent_id: c.parent_id,
    name: c.name,
    sort: c.sort,
    entry_count: await ctx.repo.countEntries(ctx.userId, { categoryId: c.id }),
  };
}

/** 他人或已删除的资源一律 404（开发规范 §7：不透露资源是否存在）。 */
export async function ownSpace(ctx: Ctx, id: string): Promise<SpaceRow> {
  const s = await ctx.repo.getSpace(ctx.userId, uuid(id, 'spaceId'));
  if (!s) throw notFound();
  return s;
}
export async function ownCategory(ctx: Ctx, id: string): Promise<CategoryRow> {
  const c = await ctx.repo.getCategory(ctx.userId, uuid(id, 'categoryId'));
  if (!c) throw notFound();
  return c;
}

export async function toSpaceList(ctx: Ctx, rows: SpaceRow[]) {
  return Promise.all(rows.map((s) => toSpace(ctx, s)));
}

export async function listSpaces(ctx: Ctx) {
  return Promise.all((await ctx.repo.listSpaces(ctx.userId)).map((s) => toSpace(ctx, s)));
}

function parseSpaceInput(body: unknown) {
  const b = asObject(body);
  return {
    name: str(b.name, 'name', { min: 1, max: 20, trim: true }),
    type: b.type === undefined ? undefined : oneOf(b.type, 'type', ['role', 'custom'] as const),
    description: optStr(b.description, 'description', { max: 100 }),
    icon: optStr(b.icon, 'icon', { max: 64 }),
  };
}

/**
 * space_create / category_create 只在成功时写一条（裁定 2026-10-28 20:41）。
 * 成功路径的 props 与原来的 runTracked 相同：业务字段，再加上 success 与 duration_ms。
 * 失败不调用 trackServerEvent。写入失败仍由 emitServerEvent 吞掉。
 */
async function trackCreated<T>(
  ctx: Ctx,
  name: 'space_create' | 'category_create',
  run: (props: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const props: Record<string, unknown> = {};
  const started = ctx.clock.now().getTime();
  const result = await run(props);
  props.success = true;
  props.duration_ms = Math.max(0, ctx.clock.now().getTime() - started);
  await emitServerEvent(ctx.repo, ctx.userId, name, props);
  return result;
}

export async function createSpace(ctx: Ctx, body: unknown) {
  return trackCreated(ctx, 'space_create', (props) => createSpaceBody(ctx, body, props));
}

async function createSpaceBody(ctx: Ctx, body: unknown, props: Record<string, unknown>) {
  const input = parseSpaceInput(body);
  props.type = input.type ?? 'custom';
  const existing = await ctx.repo.listSpaces(ctx.userId);
  if (existing.length >= MAX_SPACES)
    throw limitExceeded('space', MAX_SPACES, `已达到 ${MAX_SPACES} 个空间上限`);
  const row = await unique(() =>
    ctx.repo.insertSpace({
      user_id: ctx.userId,
      name: input.name,
      type: input.type ?? 'custom',
      role_key: null,
      description: input.description ?? null,
      icon: input.icon ?? null,
      sort: existing.reduce((m, s) => Math.max(m, s.sort), -1) + 1,
      is_system: false,
    }),
  );
  props.type = row.type;
  return toSpace(ctx, row);
}

/** 系统空间（读书）仅可重命名。 */
export async function updateSpace(ctx: Ctx, id: string, body: unknown) {
  const s = await ownSpace(ctx, id);
  const input = parseSpaceInput(body);
  const patch: Partial<SpaceRow> = { name: input.name };
  if (!s.is_system) {
    if (input.type !== undefined) patch.type = input.type;
    if (input.description !== undefined) patch.description = input.description;
    if (input.icon !== undefined) patch.icon = input.icon;
  } else if (
    input.type !== undefined ||
    input.description !== undefined ||
    input.icon !== undefined
  ) {
    throw new HttpError('FORBIDDEN', '系统空间只能重命名');
  }
  return toSpace(ctx, await unique(() => ctx.repo.updateSpace(ctx.userId, s.id, patch)));
}

export async function deleteSpace(ctx: Ctx, id: string, body: unknown) {
  const s = await ownSpace(ctx, id);
  const confirm = str(asObject(body).confirm_name, 'confirm_name');
  if (s.is_system) throw new HttpError('FORBIDDEN', '系统空间不可删除');
  if (confirm !== s.name) throw invalid('confirm_name', 'mismatch');
  await ctx.repo.softDeleteSpace(ctx.userId, s.id);
}

export async function listCategories(ctx: Ctx, spaceId: string) {
  const s = await ownSpace(ctx, spaceId);
  return Promise.all(
    (await ctx.repo.listCategories(ctx.userId, s.id)).map((c) => toCategory(ctx, c)),
  );
}

export async function createCategory(ctx: Ctx, spaceId: string, body: unknown) {
  return trackCreated(ctx, 'category_create', (props) =>
    createCategoryBody(ctx, spaceId, body, props),
  );
}

async function createCategoryBody(
  ctx: Ctx,
  spaceId: string,
  body: unknown,
  props: Record<string, unknown>,
) {
  const s = await ownSpace(ctx, spaceId);
  // 分类行没有 type。附录 D 的 type 记所在空间的 type（role / reading / custom）。
  props.type = s.type;
  const name = str(asObject(body).name, 'name', { min: 1, max: 20, trim: true });
  const cats = await ctx.repo.listCategories(ctx.userId, s.id);
  if (cats.length >= MAX_CATEGORIES)
    throw limitExceeded('category', MAX_CATEGORIES, `每个空间最多 ${MAX_CATEGORIES} 个分类`);
  const row = await unique(() =>
    ctx.repo.insertCategory({
      space_id: s.id,
      user_id: ctx.userId,
      parent_id: null,
      name,
      sort: cats.reduce((m, c) => Math.max(m, c.sort), -1) + 1,
    }),
  );
  return toCategory(ctx, row);
}

/** 拖拽排序：category_ids 必须恰好是该空间全部分类（无重复、无遗漏）。 */
export async function reorderCategories(ctx: Ctx, spaceId: string, body: unknown) {
  const s = await ownSpace(ctx, spaceId);
  const ids = asObject(body).category_ids;
  if (!Array.isArray(ids)) throw invalid('category_ids', 'must_be_array');
  ids.forEach((v, i) => uuid(v, `category_ids[${i}]`));
  // 原子保存（Supabase 走 category_reorder RPC）：ID 集合必须与该空间全部分类一致。
  if (!(await ctx.repo.reorderCategories(ctx.userId, s.id, ids as string[]))) {
    throw invalid('category_ids', 'must_match_space_categories');
  }
}

export async function renameCategory(ctx: Ctx, id: string, body: unknown) {
  const c = await ownCategory(ctx, id);
  const name = str(asObject(body).name, 'name', { min: 1, max: 20, trim: true });
  return toCategory(ctx, await unique(() => ctx.repo.updateCategory(ctx.userId, c.id, { name })));
}

/**
 * 删除分类（F04 / AC-04-2，裁定 §8）：
 * - 空分类不传 mode 直接删；有条目未传 mode → 409 STATE_CONFLICT {reason: mode_required, entry_count}；
 * - mode=move 缺 target 或 target=自身 → 400；target 在别的空间 / 已删 / 非本人 → 404；
 * - 系统空间里的分类同样可删、可排序（PRD F03，与普通空间一样）。
 */
export async function deleteCategory(ctx: Ctx, id: string, body: unknown) {
  const c = await ownCategory(ctx, id);
  const b = asObject(body);
  const mode =
    b.mode === undefined ? undefined : oneOf(b.mode, 'mode', ['move', 'delete_all'] as const);
  const count = await ctx.repo.countEntries(ctx.userId, { categoryId: c.id });
  if (count > 0 && mode === undefined) {
    throw new HttpError('STATE_CONFLICT', '分类下还有条目，请选择处理方式', {
      reason: 'mode_required',
      entry_count: count,
    });
  }
  if (mode === 'move') {
    const targetId = uuid(b.target_category_id, 'target_category_id');
    if (targetId === c.id) throw invalid('target_category_id', 'same_as_source');
    const t = await ctx.repo.getCategory(ctx.userId, targetId);
    if (!t || t.space_id !== c.space_id) throw notFound();
    if (count > 0) await ctx.repo.moveEntries(ctx.userId, c.id, t.id);
  } else if (mode === 'delete_all' && count > 0) {
    await ctx.repo.softDeleteEntriesInCategory(ctx.userId, c.id);
  }
  await ctx.repo.softDeleteCategory(ctx.userId, c.id);
}
