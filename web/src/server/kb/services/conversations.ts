import { HttpError, invalid, notFound } from '@/server/http/respond';
import { asObject, int, isUuid, oneOf, str, uuid, type Obj } from '@/server/http/validate';
import type { Ctx } from '../context';
import type { ConversationRow, ConvType, MessageRow, ScopeRow } from '../repo/types';
import { trackServerEvent } from './events';

const TYPES = ['chat', 'qa', 'reading'] as const;
const MODES = ['space', 'categories', 'all'] as const;

function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') throw invalid(field, 'must_be_boolean');
  return v;
}

function parseScope(v: unknown): ScopeRow {
  const o = asObject(v, 'space_scope');
  if (o.mode === undefined) throw invalid('space_scope.mode', 'required');
  const mode = oneOf(o.mode, 'space_scope.mode', MODES);
  if (mode === 'space') return { mode, space_id: uuid(o.space_id, 'space_scope.space_id') };
  if (mode === 'categories') {
    if (!Array.isArray(o.category_ids) || o.category_ids.length < 1)
      throw invalid('space_scope.category_ids', 'min_items_1');
    if (o.category_ids.length > 50) throw invalid('space_scope.category_ids', 'max_items_50');
    return {
      mode,
      category_ids: o.category_ids.map((x, i) => uuid(x, `space_scope.category_ids[${i}]`)),
    };
  }
  return { mode: 'all' };
}

async function verifyScope(ctx: Ctx, scope: ScopeRow) {
  if (scope.mode === 'space') {
    const s = await ctx.repo.getSpace(ctx.userId, scope.space_id!);
    if (!s) throw invalid('space_scope.space_id', 'not_found');
  }
  if (scope.mode === 'categories') {
    for (const [i, id] of scope.category_ids!.entries()) {
      const c = await ctx.repo.getCategory(ctx.userId, id);
      if (!c) throw invalid(`space_scope.category_ids[${i}]`, 'not_found');
    }
  }
}

export function toConversation(c: ConversationRow) {
  return {
    id: c.id,
    type: c.type,
    title: c.title,
    use_kb: c.use_kb,
    space_scope: c.space_scope,
    book_title: c.book_title,
    book_author: c.book_author,
    updated_at: c.updated_at,
  };
}

export function toMessage(m: MessageRow) {
  return {
    id: m.id,
    role: m.role === 'system' ? 'assistant' : m.role,
    content: m.content,
    citations: m.citations,
    no_kb_hit: m.no_kb_hit,
    card_type: m.card_type,
    card_payload: m.card_payload,
    feedback: m.feedback,
    status: m.status,
    created_at: m.created_at,
  };
}

function encodeCursor(c: ConversationRow): string {
  return Buffer.from(JSON.stringify({ k: c.updated_at, i: c.id })).toString('base64url');
}
function decodeCursor(c: string): { key: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString()) as { k?: unknown; i?: unknown };
    if (typeof v.k === 'string' && isUuid(v.i)) return { key: v.k, id: v.i };
  } catch {
    /* fallthrough */
  }
  throw invalid('cursor', 'invalid');
}

/** GET /conversations */
export async function listConversations(ctx: Ctx, params: URLSearchParams) {
  const p = (k: string) => params.get(k) ?? undefined;
  if (p('type') === undefined) throw invalid('type', 'required');
  const type = oneOf<ConvType>(p('type'), 'type', TYPES);
  const rawQ = p('q') === undefined ? undefined : str(p('q'), 'q', { max: 100, trim: true });
  const text = rawQ ? rawQ : undefined;
  const limit = p('limit') === undefined ? 20 : int(p('limit'), 'limit', { min: 1, max: 50 });
  const rows = await ctx.repo.listConversations(ctx.userId, {
    type,
    text,
    limit: limit + 1,
    after: p('cursor') === undefined ? undefined : decodeCursor(p('cursor')!),
  });
  const page = rows.slice(0, limit);
  return {
    items: page.map(toConversation),
    next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null,
  };
}

/** POST /conversations */
export async function createConversation(ctx: Ctx, body: unknown) {
  const b = asObject(body);
  if (b.type === undefined) throw invalid('type', 'required');
  const type = oneOf<ConvType>(b.type, 'type', TYPES);
  let book_title: string | null = null;
  let book_author: string | null = null;
  if (type === 'reading') {
    if (b.book_title === undefined) throw invalid('book_title', 'required');
    book_title = str(b.book_title, 'book_title', { min: 1, max: 50, trim: true });
    if (b.book_author !== undefined)
      book_author = str(b.book_author, 'book_author', { max: 50, trim: true });
  } else if (b.book_title !== undefined || b.book_author !== undefined) {
    throw invalid('book_title', 'not_allowed');
  }
  // F08：问答省略 use_kb 时恒开。对话和读书仍缺省关闭。显式 true/false 原样保存。
  const use_kb = b.use_kb === undefined ? type === 'qa' : bool(b.use_kb, 'use_kb');
  const space_scope =
    b.space_scope === undefined ? { mode: 'all' as const } : parseScope(b.space_scope);
  await verifyScope(ctx, space_scope);
  const row = await ctx.repo.insertConversation({
    user_id: ctx.userId,
    type,
    title: null,
    use_kb,
    space_scope,
    book_title,
    book_author,
  });
  if (type === 'reading') {
    try {
      // 创建接口不接收文件。has_file 仅当请求体给出布尔 true。书名不进埋点。
      await trackServerEvent(ctx.repo, ctx.userId, 'reading_session_create', {
        has_file: b.has_file === true,
      });
    } catch {
      // 埋点失败不影响会话创建。
    }
  }
  return toConversation(row);
}

/** GET /conversations/{id} */
export async function getConversation(ctx: Ctx, id: string) {
  const c = await ctx.repo.getConversation(ctx.userId, uuid(id, 'conversationId'));
  if (!c) throw notFound();
  const messages = await ctx.repo.listMessages(ctx.userId, c.id);
  return { ...toConversation(c), messages: messages.map(toMessage) };
}

/** 只给会话改名补 resource。书名、作者仍走 str，保持 book_* 文案行。 */
function renameTitle(v: unknown): string {
  try {
    return str(v, 'title', { min: 1, max: 50, trim: true });
  } catch (e) {
    if (
      e instanceof HttpError &&
      e.code === 'VALIDATION_ERROR' &&
      typeof e.details?.reason === 'string' &&
      e.details.reason.startsWith('max_length')
    ) {
      throw new HttpError(e.code, e.message, { ...e.details, resource: 'conversation' });
    }
    throw e;
  }
}

function patchOf(b: Obj) {
  const patch: Partial<Pick<ConversationRow, 'title' | 'use_kb' | 'space_scope'>> = {};
  if (b.title !== undefined) patch.title = renameTitle(b.title);
  if (b.use_kb !== undefined) patch.use_kb = bool(b.use_kb, 'use_kb');
  if (b.space_scope !== undefined) patch.space_scope = parseScope(b.space_scope);
  return patch;
}

/** PATCH /conversations/{id} */
export async function updateConversation(ctx: Ctx, id: string, body: unknown) {
  const cid = uuid(id, 'conversationId');
  const cur = await ctx.repo.getConversation(ctx.userId, cid);
  if (!cur) throw notFound();
  const patch = patchOf(asObject(body));
  if (patch.space_scope) await verifyScope(ctx, patch.space_scope);
  if (!Object.keys(patch).length) return toConversation(cur);
  const row = await ctx.repo.updateConversation(ctx.userId, cid, patch);
  if (!row) throw notFound();
  return toConversation(row);
}

/** DELETE /conversations/{id} */
export async function deleteConversation(ctx: Ctx, id: string) {
  if (!(await ctx.repo.softDeleteConversation(ctx.userId, uuid(id, 'conversationId'))))
    throw notFound();
}
