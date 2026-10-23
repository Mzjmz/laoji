import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CategoryRow,
  EntryQuery,
  EntryRow,
  EventRow,
  OnboardingPlan,
  ProfileRow,
  QuotaUsageRow,
  Repo,
  SpaceRow,
} from './types';
import { UniqueViolation } from './types';

type R<T> = { data: T | null; error: { code?: string; message?: string } | null };
const ENTRY_COLS =
  'id,user_id,space_id,category_id,title,question,key_points,content_md,tags,difficulty,source_type,source_ref_id,status,embedding_status,version,created_at,updated_at,deleted_at';
const PROFILE_COLS = 'id,email,nickname,avatar_url,target_roles,onboarded,status,created_at';

/** 错误只带 code，不带原文（开发规范 §8）；23505 唯一冲突转 UniqueViolation。 */
function check<T>(r: R<T>): T | null {
  if (r.error) {
    if (r.error.code === '23505') throw new UniqueViolation();
    throw new Error(`db error ${r.error.code ?? 'unknown'}`);
  }
  return r.data;
}
function must<T>(r: R<T>): T {
  const d = check(r);
  if (d === null) throw new Error('db error no_data');
  return d;
}
/** PostgREST or() 里的值加双引号转义，防注入。 */
const q = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** public_config 60 秒缓存（含 feature_questions_enabled），进程级。 */
const CONFIG_TTL_MS = 60_000;
let configCache: { at: number; cfg: Record<string, unknown>; questions: boolean } | null = null;
export function resetConfigCache(): void {
  configCache = null;
}

/**
 * Supabase 实现：user 客户端（RLS，本人数据）+ service 客户端（system_config、quota_config 等仅 service_role 可读的表）。
 * 本人数据的查询仍显式带 user_id 条件，与 RLS 双保险。
 */
export class SupabaseRepo implements Repo {
  constructor(
    private readonly userDb: SupabaseClient | null,
    private readonly svc: SupabaseClient,
    private readonly now: () => number = Date.now,
  ) {}

  private get db(): SupabaseClient {
    if (!this.userDb) throw new Error('user client required');
    return this.userDb;
  }

  async getProfile(u: string) {
    return check(
      await this.db.from('profile').select(PROFILE_COLS).eq('id', u).maybeSingle(),
    ) as ProfileRow | null;
  }
  async updateProfile(u: string, patch: Partial<Pick<ProfileRow, 'nickname' | 'avatar_url'>>) {
    return must(
      await this.db.from('profile').update(patch).eq('id', u).select(PROFILE_COLS).single(),
    ) as ProfileRow;
  }
  async resolveAvatarUrl(u: string, fileId: string) {
    // TODO(BE-2/L2): 头像上传（/me/avatar）与存储桶未定，暂按本人 upload_file 存在返回 storage_key 的公开路径。
    const f = check(
      await this.db
        .from('upload_file')
        .select('storage_key')
        .eq('id', fileId)
        .eq('user_id', u)
        .maybeSingle(),
    ) as { storage_key: string } | null;
    return f ? `avatars/${f.storage_key}` : null;
  }

  private async loadConfig() {
    if (configCache && this.now() - configCache.at < CONFIG_TTL_MS) return configCache;
    const rows = (check(await this.svc.from('public_config').select('key,value')) ?? []) as {
      key: string;
      value: unknown;
    }[];
    const fq = check(
      await this.svc
        .from('system_config')
        .select('value')
        .eq('key', 'feature_questions_enabled')
        .maybeSingle(),
    ) as { value: unknown } | null;
    configCache = {
      at: this.now(),
      cfg: Object.fromEntries(rows.map((r) => [r.key, r.value])),
      questions: fq?.value === true,
    };
    return configCache;
  }
  async getPublicConfig() {
    return { ...(await this.loadConfig()).cfg };
  }
  async getFeatureQuestionsEnabled() {
    return (await this.loadConfig()).questions;
  }
  async getEntriesMax() {
    const r = check(
      await this.svc.from('system_config').select('value').eq('key', 'entries_max').maybeSingle(),
    ) as { value: unknown } | null;
    return typeof r?.value === 'number' ? r.value : null;
  }

  async getQuotaLimits(u: string) {
    const rows = (check(
      await this.svc
        .from('quota_config')
        .select('key,default_value,user_id')
        .or(`user_id.is.null,user_id.eq.${u}`),
    ) ?? []) as { key: string; default_value: number; user_id: string | null }[];
    const out: Record<string, number> = {};
    for (const r of rows.filter((x) => !x.user_id)) out[r.key] = r.default_value;
    for (const r of rows.filter((x) => x.user_id)) out[r.key] = r.default_value;
    return out;
  }
  async getQuotaUsage(u: string, date: string) {
    return (check(
      await this.db
        .from('quota_usage')
        .select('key,used,reserved')
        .eq('user_id', u)
        .eq('date', date),
    ) ?? []) as QuotaUsageRow[];
  }
  async getQuotaWarnKinds(u: string, date: string) {
    const rows = (check(
      await this.svc.from('quota_warn_log').select('kind').eq('user_id', u).eq('quota_date', date),
    ) ?? []) as { kind: string }[];
    return rows.map((r) => r.kind);
  }
  async insertEvents(rows: EventRow[]) {
    // 事件表无读策略，用 service 客户端写入；user_id 由服务端鉴权得出，不信任客户端。
    check(await this.svc.from('event').insert(rows));
  }

  async completeOnboarding(_u: string, plan: OnboardingPlan) {
    const r = check(
      await this.db.rpc('onboarding_complete', { p_roles: plan.roles, p_spaces: plan.spaces }),
    ) as SpaceRow[] | null;
    return r && r.length ? r : null;
  }

  async listSpaces(u: string) {
    return (check(
      await this.db
        .from('space')
        .select('*')
        .eq('user_id', u)
        .is('deleted_at', null)
        .order('sort')
        .order('created_at'),
    ) ?? []) as SpaceRow[];
  }
  async getSpace(u: string, id: string) {
    return check(
      await this.db
        .from('space')
        .select('*')
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as SpaceRow | null;
  }
  async insertSpace(row: Omit<SpaceRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>) {
    return must(await this.db.from('space').insert(row).select('*').single()) as SpaceRow;
  }
  async updateSpace(u: string, id: string, patch: Partial<SpaceRow>) {
    return must(
      await this.db.from('space').update(patch).eq('user_id', u).eq('id', id).select('*').single(),
    ) as SpaceRow;
  }
  async softDeleteSpace(_u: string, id: string) {
    check(await this.db.rpc('space_soft_delete', { p_space: id }));
  }

  async listCategories(u: string, spaceId: string) {
    return (check(
      await this.db
        .from('category')
        .select('*')
        .eq('user_id', u)
        .eq('space_id', spaceId)
        .is('deleted_at', null)
        .order('sort')
        .order('created_at'),
    ) ?? []) as CategoryRow[];
  }
  async getCategory(u: string, id: string) {
    return check(
      await this.db
        .from('category')
        .select('*')
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as CategoryRow | null;
  }
  async insertCategory(row: Omit<CategoryRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>) {
    return must(await this.db.from('category').insert(row).select('*').single()) as CategoryRow;
  }
  async updateCategory(u: string, id: string, patch: Partial<CategoryRow>) {
    return must(
      await this.db
        .from('category')
        .update(patch)
        .eq('user_id', u)
        .eq('id', id)
        .select('*')
        .single(),
    ) as CategoryRow;
  }
  async softDeleteCategory(u: string, id: string) {
    check(
      await this.db
        .from('category')
        .update({ deleted_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('id', id),
    );
  }
  async moveEntries(u: string, from: string, to: string) {
    const t = await this.getCategory(u, to);
    if (!t) throw new Error('db error target_missing');
    check(
      await this.db
        .from('entry')
        .update({ category_id: to, space_id: t.space_id })
        .eq('user_id', u)
        .eq('category_id', from)
        .is('deleted_at', null),
    );
  }
  async softDeleteEntriesInCategory(u: string, cat: string) {
    check(
      await this.db
        .from('entry')
        .update({ deleted_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('category_id', cat)
        .is('deleted_at', null),
    );
  }
  async reorderCategories(_u: string, spaceId: string, ids: string[]) {
    return check(await this.db.rpc('category_reorder', { p_space: spaceId, p_ids: ids })) === true;
  }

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
    // TODO(collation): title_asc 的游标比较依赖 DB 排序规则，与内存实现 localeCompare 可能不同；联调时用 staging 验证。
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
    if (max === null) return this.insertEntry(row);
    const r = check(
      await this.db.rpc('entry_insert_capped', { p_row: row, p_max: max }),
    ) as EntryRow | null;
    return r ?? ('limit_exceeded' as const);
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
}

/** Supabase Auth 校验 access_token（service 客户端调用 auth.getUser，不信任 JWT 自解析）。 */
export function supabaseTokenVerifier(svc: SupabaseClient) {
  return {
    async verify(token: string): Promise<string | null> {
      const { data, error } = await svc.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
  };
}
