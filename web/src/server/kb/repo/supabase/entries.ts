import { HttpError, notFound } from '@/server/http/respond';
import type { EmbeddingRow, EntryQuery, EntryRow, Repo, SearchHitRow, SearchQuery } from '../types';
import { ENTRY_COLS, SupabaseBase, check, must, q } from './base';
import type { R } from './base';

type RpcErr = { code?: string; message?: string } | null;
type RpcThrow = () => HttpError;

/** 0009：errcode P0001，message 为稳定业务码。其它错误返回 null，交给 check。 */
function rpcBiz(error: RpcErr): string | null {
  if (error?.code !== 'P0001') return null;
  return (error.message ?? '').trim();
}

const RPC_HTTP: Record<string, RpcThrow> = {
  NOT_FOUND: () => notFound(),
  UNAUTHORIZED: () => new HttpError('UNAUTHORIZED', '登录已过期，请重新登录'),
  FORBIDDEN: () => new HttpError('FORBIDDEN', '系统空间不可删除'),
  CONFLICT_NAME_EXISTS: () => new HttpError('CONFLICT_NAME_EXISTS', '名称已存在'),
  VALIDATION_ERROR: () => new HttpError('VALIDATION_ERROR', '参数不正确'),
};

/** 未单独消化的 P0001 业务码抛 HttpError；未知码仍只带 P0001，不带原文。 */
export function raiseRpc(error: RpcErr, override?: Record<string, RpcThrow>): void {
  const biz = rpcBiz(error);
  if (biz === null) return;
  const make = override?.[biz] ?? RPC_HTTP[biz];
  if (make) throw make();
  throw new Error('db error P0001');
}

export const ENTRY_METHODS = [
  'countEntries',
  'listEntries',
  'getEntry',
  'getEntriesByIds',
  'insertEntry',
  'insertEntryCapped',
  'updateEntry',
  'softDeleteEntry',
  'searchEntries',
  'upsertEmbedding',
  'setEmbeddingStatus',
  'getEmbeddingRetry',
] as const satisfies readonly (keyof Repo)[];
export type EntryMethod = (typeof ENTRY_METHODS)[number];
export type EntriesRepo = Pick<Repo, EntryMethod>;

/** 条目 / 检索（原 repo/supabase.ts 261–352 行）。 */
export class SupabaseEntriesRepo extends SupabaseBase implements EntriesRepo {
  async countEntries(u: string, by: { spaceId?: string; categoryId?: string }) {
    let b = this.db
      .from('entry')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', u)
      .is('deleted_at', null);
    if (by.spaceId) b = b.eq('space_id', by.spaceId);
    if (by.categoryId) b = b.eq('category_id', by.categoryId);
    const r = await b;
    if (r.error) throw new Error(`db error ${r.error.code ?? 'unknown'}`);
    return r.count ?? 0;
  }
  async listEntries(u: string, qy: EntryQuery) {
    const col =
      qy.sort === 'title_asc' ? 'title' : qy.sort === 'created_desc' ? 'created_at' : 'updated_at';
    const asc = qy.sort === 'title_asc';
    let b = this.db.from('entry').select(ENTRY_COLS).eq('user_id', u).is('deleted_at', null);
    if (qy.space_id) b = b.eq('space_id', qy.space_id);
    if (qy.category_id) b = b.eq('category_id', qy.category_id);
    if (qy.tag) b = b.contains('tags', [qy.tag]);
    if (qy.difficulty) b = b.eq('difficulty', qy.difficulty);
    if (qy.status) b = b.eq('status', qy.status);
    if (qy.after) {
      const op = asc ? 'gt' : 'lt';
      b = b.or(
        `${col}.${op}.${q(qy.after.key)},and(${col}.eq.${q(qy.after.key)},id.${op}.${qy.after.id})`,
      );
    }
    // TODO(collation): title_asc 游标跟数据库排序规则走，和内存 localeCompare 可能不同。
    // HTTP：tests/db/kb-entries-collation.test.ts。SQL 语义：supabase/tests/title_asc_cursor.sql（不覆盖 PostgREST or() 序列化）。
    return (check(
      await b.order(col, { ascending: asc }).order('id', { ascending: asc }).limit(qy.limit),
    ) ?? []) as EntryRow[];
  }
  async getEntry(u: string, id: string) {
    return check(
      await this.db
        .from('entry')
        .select(ENTRY_COLS)
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as EntryRow | null;
  }
  async getEntriesByIds(u: string, ids: string[]) {
    if (!ids.length) return [];
    return (check(
      await this.db
        .from('entry')
        .select(ENTRY_COLS)
        .eq('user_id', u)
        .in('id', ids)
        .is('deleted_at', null),
    ) ?? []) as EntryRow[];
  }
  async insertEntry(
    row: Omit<
      EntryRow,
      'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
    >,
  ) {
    return must(await this.db.from('entry').insert(row).select(ENTRY_COLS).single()) as EntryRow;
  }
  async insertEntryCapped(
    row: Omit<
      EntryRow,
      'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
    >,
    max: number | null,
  ) {
    // entries_max 为 null（未配置 / 读不到）→ 不限制，直接 insert。
    if (max === null) return this.insertEntry(row);
    // 上限由函数内 entries_max_value() 读取，0009 已去掉 p_max。
    const r = (await this.db.rpc('entry_insert_capped', { p_row: row })) as R<EntryRow>;
    // 与 memory 的 limit_exceeded 同口径；这里直接抛服务层同款错误，resource 用单数。
    if (rpcBiz(r.error) === 'ENTRIES_LIMIT') {
      throw new HttpError('LIMIT_EXCEEDED', `最多 ${max} 条条目`, {
        resource: 'entry',
        limit: max,
      });
    }
    raiseRpc(r.error);
    // 无错误但没有行：保持原约定，返回 limit_exceeded，服务层再转 LIMIT_EXCEEDED。
    return check(r) ?? ('limit_exceeded' as const);
  }
  async updateEntry(u: string, id: string, version: number, patch: Partial<EntryRow>) {
    const r = await this.db
      .from('entry')
      .update({ ...patch, version: version + 1 })
      .eq('user_id', u)
      .eq('id', id)
      .eq('version', version)
      .is('deleted_at', null)
      .select(ENTRY_COLS)
      .maybeSingle();
    return check(r as R<EntryRow>);
  }
  async softDeleteEntry(u: string, id: string) {
    const r = check(
      await this.db
        .from('entry')
        .update({ deleted_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .select('id'),
    ) as { id: string }[] | null;
    return (r?.length ?? 0) > 0;
  }

  /** 向量表无写策略，必须走 service_role。主键 (entry_id, chunk_index, model)。 */
  async upsertEmbedding(row: EmbeddingRow) {
    check(
      await this.svc
        .from('entry_embedding')
        .upsert(row, { onConflict: 'entry_id,chunk_index,model' }),
    );
  }
  async setEmbeddingStatus(
    u: string,
    id: string,
    status: EntryRow['embedding_status'],
    retryDelta = 0,
  ) {
    let embedding_retry: number | undefined;
    if (retryDelta) {
      const cur = check(
        await this.embedDb()
          .from('entry')
          .select('embedding_retry')
          .eq('user_id', u)
          .eq('id', id)
          .maybeSingle(),
      ) as { embedding_retry?: number } | null;
      embedding_retry = (cur?.embedding_retry ?? 0) + retryDelta;
    }
    const patch =
      embedding_retry === undefined
        ? { embedding_status: status }
        : { embedding_status: status, embedding_retry };
    return check(
      await this.embedDb()
        .from('entry')
        .update(patch)
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .select(ENTRY_COLS)
        .maybeSingle(),
    ) as EntryRow | null;
  }
  async getEmbeddingRetry(u: string, id: string) {
    const cur = check(
      await this.embedDb()
        .from('entry')
        .select('embedding_retry')
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as { embedding_retry?: number } | null;
    if (!cur) return null;
    return cur.embedding_retry ?? 0;
  }
  /** 0011 签名。security invoker，RLS 限本人，函数不收 user id。tags/difficulty 由服务层再滤。 */
  async searchEntries(_u: string, q: SearchQuery) {
    const raw = check(
      await this.db.rpc('search_entries_with_total', {
        p_query: q.query,
        p_query_vec: q.query_vec,
        p_model: q.model,
        p_space_ids: q.space_ids?.length ? q.space_ids : null,
        p_category_ids: q.category_ids?.length ? q.category_ids : null,
        p_limit: q.limit,
        p_offset: q.offset,
      }),
    );
    // total 是 bigint，PostgREST 可能给数字或数字字符串；无行时没有该列。
    const rows = (Array.isArray(raw) ? raw : []) as (SearchHitRow & {
      total?: number | string;
    })[];
    const matched =
      q.mode === 'semantic'
        ? rows.filter((h) => h.vec_score > 0)
        : q.mode === 'keyword'
          ? rows.filter((h) => h.kw_score > 0)
          : rows.filter((h) => h.kw_score > 0 || h.vec_score > 0);
    const hits: SearchHitRow[] = matched.map((h) => ({
      entry_id: h.entry_id,
      kw_score: h.kw_score,
      vec_score: h.vec_score,
      score: h.score,
    }));
    const n = rows.length === 0 ? 0 : Number(rows[0].total);
    return { hits, total: Number.isFinite(n) ? n : 0 };
  }
}
