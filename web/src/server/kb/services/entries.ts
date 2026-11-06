import { HttpError, invalid, notFound } from '@/server/http/respond';
import type { Ctx } from '../context';
import { writeEntryEmbedding } from '../embed';
import type { Difficulty, EntryRow, EntrySort, EntrySource } from '../repo/types';
import { runTracked } from './events';
import { limitExceeded } from './spaces';
import {
  asObject,
  int,
  isUuid,
  oneOf,
  str,
  strArray,
  uuid,
  type Obj,
} from '@/server/http/validate';

/** 条目总数上限读 system_config.entries_max（PRD v2.7.4）；null / 读不到 / 非正整数 = 不限制。 */
const DIFFICULTIES = ['junior', 'mid', 'senior'] as const;
const SOURCES = ['manual', 'paste', 'file', 'ai', 'reading'] as const; // interview 为二期保留值，一期不写入
const SORTS = ['updated_desc', 'created_desc', 'title_asc'] as const;
const STATUSES = ['draft', 'organizing', 'pending_confirm', 'active'] as const;

/** 去 Markdown 后取前 120 字（FE2-疑问裁定 A7），列表 / 检索展示用。 */
export function makeExcerpt(md: string | null): string {
  if (!md) return '';
  const plain = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(.+?)\1/g, '$2')
    .replace(/^\s*([-*_]\s*){3,}$/gm, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...plain].slice(0, 120).join('');
}

/** full=false 用于列表：不返回 content_md（全文走 GET /entries/{id}）。 */
export function toEntry(e: EntryRow, full = true) {
  return {
    id: e.id,
    space_id: e.space_id,
    category_id: e.category_id,
    title: e.title,
    question: e.question ?? undefined,
    key_points: e.key_points,
    ...(full ? { content_md: e.content_md ?? undefined } : {}),
    excerpt: makeExcerpt(e.content_md),
    tags: e.tags,
    difficulty: e.difficulty,
    source_type: e.source_type,
    source_ref_id: e.source_ref_id ?? undefined,
    status: e.status,
    embedding_status: e.embedding_status,
    version: e.version,
    created_at: e.created_at,
    updated_at: e.updated_at,
  };
}

type Fields = Partial<
  Pick<
    EntryRow,
    | 'space_id'
    | 'category_id'
    | 'title'
    | 'question'
    | 'key_points'
    | 'content_md'
    | 'tags'
    | 'difficulty'
    | 'source_type'
    | 'source_ref_id'
    | 'status'
  >
>;

/**
 * 超长才补 resource。field 与 reason 仍是 str 抛出的那一对。
 * min_length、类型错误不带 resource，避免改掉非超长文案。
 */
function strWithResource(
  v: unknown,
  field: string,
  o: { min?: number; max?: number; trim?: boolean },
  resource: 'entry',
): string {
  try {
    return str(v, field, o);
  } catch (e) {
    if (
      e instanceof HttpError &&
      e.code === 'VALIDATION_ERROR' &&
      typeof e.details?.reason === 'string' &&
      e.details.reason.startsWith('max_length')
    ) {
      throw new HttpError(e.code, e.message, { ...e.details, resource });
    }
    throw e;
  }
}

/** 按 EntryInput（openapi 2.2.0 / F05 字段长度）解析，只取出现的字段。 */
export function parseEntryInput(b: Obj): Fields {
  const f: Fields = {};
  if (b.space_id !== undefined) f.space_id = uuid(b.space_id, 'space_id');
  if (b.category_id !== undefined) f.category_id = uuid(b.category_id, 'category_id');
  if (b.title !== undefined)
    f.title = strWithResource(b.title, 'title', { min: 1, max: 100, trim: true }, 'entry');
  if (b.question !== undefined)
    f.question = strWithResource(b.question, 'question', { max: 500 }, 'entry');
  if (b.key_points !== undefined) f.key_points = strArray(b.key_points, 'key_points', 10, 100);
  if (b.content_md !== undefined)
    f.content_md = strWithResource(b.content_md, 'content_md', { max: 20000 }, 'entry');
  if (b.tags !== undefined) f.tags = strArray(b.tags, 'tags', 10, 10);
  if (b.difficulty !== undefined)
    f.difficulty =
      b.difficulty === null ? null : oneOf<Difficulty>(b.difficulty, 'difficulty', DIFFICULTIES);
  if (b.source_type !== undefined)
    f.source_type = oneOf<EntrySource>(b.source_type, 'source_type', SOURCES);
  if (b.source_ref_id !== undefined) f.source_ref_id = uuid(b.source_ref_id, 'source_ref_id');
  if (b.status !== undefined) f.status = oneOf(b.status, 'status', ['draft', 'active'] as const);
  return f;
}

/** 校验分类属于本人且属于给定空间（未给空间时取分类所在空间）。 */
async function resolvePlacement(ctx: Ctx, spaceId: string | undefined, categoryId: string) {
  const c = await ctx.repo.getCategory(ctx.userId, categoryId);
  if (!c) throw invalid('category_id', 'not_found');
  if (spaceId !== undefined && c.space_id !== spaceId) throw invalid('category_id', 'not_in_space');
  return { space_id: c.space_id, category_id: c.id };
}

export async function createEntry(ctx: Ctx, body: unknown) {
  return runTracked(ctx, 'entry_create', (props) => createEntryBody(ctx, body, props));
}

async function createEntryBody(ctx: Ctx, body: unknown, props: Record<string, unknown>) {
  const f = parseEntryInput(asObject(body));
  if (f.source_type !== undefined) props.source_type = f.source_type;
  if (f.title === undefined) throw invalid('title', 'required');
  if (f.category_id === undefined) throw invalid('category_id', 'required');
  const place = await resolvePlacement(ctx, f.space_id, f.category_id);
  // 种子 entries_max 属迁移，由 L1 加。并发下的精确上限由 insertEntryCapped（Supabase 走 entry_insert_capped RPC）保证。
  const cfg = await ctx.repo.getEntriesMax().catch(() => null);
  const max = typeof cfg === 'number' && Number.isInteger(cfg) && cfg > 0 ? cfg : null;
  const row = await ctx.repo.insertEntryCapped(
    {
      user_id: ctx.userId,
      ...place,
      title: f.title,
      question: f.question ?? null,
      key_points: f.key_points ?? [],
      content_md: f.content_md ?? null,
      tags: f.tags ?? [],
      difficulty: f.difficulty ?? null,
      source_type: f.source_type ?? 'manual',
      source_ref_id: f.source_ref_id ?? null,
      status: f.status ?? 'draft',
    },
    max,
  );
  if (row === 'limit_exceeded') throw limitExceeded('entry', max!, `最多 ${max} 条条目`);
  props.source_type = row.source_type;
  return toEntry(await writeEntryEmbedding(ctx, row));
}

export async function getEntry(ctx: Ctx, id: string) {
  const e = await ctx.repo.getEntry(ctx.userId, uuid(id, 'entryId'));
  if (!e) throw notFound();
  return toEntry(e);
}

/**
 * PATCH：version 乐观锁（只有「保存」走这里；本地自动草稿不调接口）。
 * 冲突 → 409 STATE_CONFLICT {reason: version_conflict, current_version}（裁定 §6）。
 * 前端文案 key entry.version_conflict（PRD v2.7.4 已确认）。
 */
export async function updateEntry(ctx: Ctx, id: string, body: unknown) {
  const b = asObject(body);
  const version = int(b.version, 'version', { min: 1 });
  const cur = await ctx.repo.getEntry(ctx.userId, uuid(id, 'entryId'));
  if (!cur) throw notFound();
  const f = parseEntryInput(b);
  const patch: Partial<EntryRow> = { ...f };
  if (f.category_id !== undefined || f.space_id !== undefined) {
    Object.assign(patch, await resolvePlacement(ctx, f.space_id, f.category_id ?? cur.category_id));
  }
  // 标题 / 问题 / 正文变化才重新向量化（search_text 含这三列）。失败不让本次保存失败。
  const reembed = f.title !== undefined || f.question !== undefined || f.content_md !== undefined;
  if (reembed) patch.embedding_status = 'pending';
  const row = await ctx.repo.updateEntry(ctx.userId, cur.id, version, patch);
  if (!row) {
    throw new HttpError(
      'STATE_CONFLICT',
      '这条内容已在别处更新，请刷新后再改，你的修改已存为草稿',
      {
        reason: 'version_conflict',
        current_version: cur.version,
      },
    );
  }
  return toEntry(reembed ? await writeEntryEmbedding(ctx, row) : row);
}

export async function deleteEntry(ctx: Ctx, id: string) {
  if (!(await ctx.repo.softDeleteEntry(ctx.userId, uuid(id, 'entryId')))) throw notFound();
}

function encodeCursor(sort: EntrySort, e: EntryRow): string {
  const key =
    sort === 'title_asc' ? e.title : sort === 'created_desc' ? e.created_at : e.updated_at;
  return Buffer.from(JSON.stringify({ s: sort, k: key, i: e.id })).toString('base64url');
}
function decodeCursor(sort: EntrySort, c: string): { key: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString()) as {
      s?: unknown;
      k?: unknown;
      i?: unknown;
    };
    if (v.s === sort && typeof v.k === 'string' && isUuid(v.i)) return { key: v.k, id: v.i };
  } catch {
    /* fallthrough */
  }
  throw invalid('cursor', 'invalid');
}

export async function listEntries(ctx: Ctx, params: URLSearchParams) {
  const p = (k: string) => params.get(k) ?? undefined;
  const sort = p('sort') === undefined ? 'updated_desc' : oneOf(p('sort'), 'sort', SORTS);
  const limit = p('limit') === undefined ? 20 : int(p('limit'), 'limit', { min: 1, max: 50 });
  const q = {
    space_id: p('space_id') === undefined ? undefined : uuid(p('space_id'), 'space_id'),
    category_id: p('category_id') === undefined ? undefined : uuid(p('category_id'), 'category_id'),
    tag: p('tag'),
    difficulty:
      p('difficulty') === undefined
        ? undefined
        : oneOf(p('difficulty'), 'difficulty', DIFFICULTIES),
    status: p('status') === undefined ? undefined : oneOf(p('status'), 'status', STATUSES),
    sort,
    limit: limit + 1,
    after: p('cursor') === undefined ? undefined : decodeCursor(sort, p('cursor')!),
  };
  const rows = await ctx.repo.listEntries(ctx.userId, q);
  const page = rows.slice(0, limit);
  return {
    items: page.map((e) => toEntry(e, false)),
    next_cursor: rows.length > limit ? encodeCursor(sort, page[page.length - 1]) : null,
  };
}
