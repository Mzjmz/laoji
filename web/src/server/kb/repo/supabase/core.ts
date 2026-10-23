import type {
  CategoryRow,
  EventRow,
  OnboardingPlan,
  ProfileRow,
  QuotaUsageRow,
  SpaceRow,
} from '../types';
import {
  CONFIG_TTL_MS,
  PROFILE_COLS,
  SupabaseBase,
  check,
  getConfigCache,
  must,
  setConfigCache,
} from './base';
import type { RestRepo } from './index';

/** profile / config / quota / events / onboarding / spaces / categories（原 repo/supabase.ts 60–260 行）。 */
export class SupabaseCoreRepo extends SupabaseBase implements RestRepo {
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
    const cached = getConfigCache();
    if (cached && this.now() - cached.at < CONFIG_TTL_MS) return cached;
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
    const next = {
      at: this.now(),
      cfg: Object.fromEntries(rows.map((r) => [r.key, r.value])),
      questions: fq?.value === true,
    };
    setConfigCache(next);
    return next;
  }
  async getPublicConfig() {
    return { ...(await this.loadConfig()).cfg };
  }
  async getFeatureQuestionsEnabled() {
    return (await this.loadConfig()).questions;
  }
  /** 缺行或值不是数字 → null（不限制）。 */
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

  // TODO(0009): onboarding_complete RPC 由 L1 迁移 0009 提供。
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
  // TODO(0009): space_soft_delete RPC 由 L1 迁移 0009 提供。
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
  // TODO(0009): 删除分类（含 move/delete 词条）改走 category_delete_move RPC（原子），
  //   0009 合入后替换 softDeleteCategory/moveEntries/softDeleteEntriesInCategory 的多步写。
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
  // TODO(0009): category_reorder RPC 由 L1 迁移 0009 提供。
  async reorderCategories(_u: string, spaceId: string, ids: string[]) {
    return check(await this.db.rpc('category_reorder', { p_space: spaceId, p_ids: ids })) === true;
  }
}
