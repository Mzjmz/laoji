import { HttpError } from '@/server/http/respond';
import { resolveQaDailyLimit } from '@/server/testConfig/resolve';
import type {
  CategoryRow,
  EventRow,
  OnboardingPlan,
  ProfileRow,
  QuotaUsageRow,
  SpaceRow,
} from '../types';
import { SupabaseChatRepo } from './chat';
import {
  CONFIG_TTL_MS,
  PROFILE_COLS,
  check,
  getConfigCache,
  getConfigInflight,
  must,
  setConfigCache,
  setConfigInflight,
} from './base';
import type { ConfigCache, R } from './base';
import { raiseRpc } from './entries';
import type { RestRepo } from './index';

/** profile / config / quota / events / onboarding / spaces / categories（原 repo/supabase.ts 60–260 行）。 */
export class SupabaseCoreRepo extends SupabaseChatRepo implements RestRepo {
  async getProfile(u: string) {
    return check(
      await this.db.from('profile').select(PROFILE_COLS).eq('id', u).maybeSingle(),
    ) as ProfileRow | null;
  }
  async updateProfile(
    u: string,
    patch: Partial<Pick<ProfileRow, 'nickname' | 'avatar_url' | 'avatar_file_id'>>,
  ) {
    return must(
      await this.db.from('profile').update(patch).eq('id', u).select(PROFILE_COLS).single(),
    ) as ProfileRow;
  }

  /** 60 秒进程级缓存：命中直接返回；并发未命中共用一次回源；回源失败不写缓存（下次重试）。 */
  private loadConfig(): Promise<ConfigCache> {
    const cached = getConfigCache();
    if (cached && this.now() - cached.at < CONFIG_TTL_MS) return Promise.resolve(cached);
    const pending = getConfigInflight();
    if (pending) return pending;
    const p = this.fetchConfig().finally(() => {
      if (getConfigInflight() === p) setConfigInflight(null);
    });
    setConfigInflight(p);
    return p;
  }
  private async fetchConfig(): Promise<ConfigCache> {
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
    const next: ConfigCache = {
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
  /** system_config 的 1b / 1d。缺行或不是 true 视为关闭，岗位解析不生成对应段。 */
  async getPrepSectionFlags() {
    const rows = check(
      await this.svc
        .from('system_config')
        .select('key,value')
        .in('key', ['feature_p1_1b_enabled', 'feature_p1_1d_enabled']),
    );
    const list = Array.isArray(rows) ? (rows as { key?: unknown; value?: unknown }[]) : [];
    const on = (key: string) => list.some((row) => row.key === key && row.value === true);
    return {
      feature_p1_1b_enabled: on('feature_p1_1b_enabled'),
      feature_p1_1d_enabled: on('feature_p1_1d_enabled'),
    };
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
    out.qa_daily = await resolveQaDailyLimit(u, out.qa_daily, { now: this.now });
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
  async countJdAnalyzeStepRetries(
    userId: string,
    since: string,
    until: string,
    jobCardId?: string,
  ): Promise<number> {
    // event 没有 select 策略，和写入一样走 service 客户端。
    const filtered = this.svc
      .from('event')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('name', 'jd_analyze_step_retry')
      .gte('created_at', since)
      .lt('created_at', until);
    const scoped =
      jobCardId === undefined ? filtered : filtered.contains('props', { job_card_id: jobCardId });
    const r = await scoped;
    if (r.error) throw new Error(`db error ${r.error.code ?? 'unknown'}`);
    return r.count ?? 0;
  }

  // 空集合 = 已引导（幂等，不抛错）。返回 null，服务层映射 STATE_CONFLICT {reason: already_onboarded}。
  async completeOnboarding(_u: string, plan: OnboardingPlan) {
    const r = (await this.db.rpc('onboarding_complete', {
      p_roles: plan.roles,
      p_spaces: plan.spaces,
    })) as R<SpaceRow[]>;
    raiseRpc(r.error);
    const rows = check(r);
    return rows && rows.length ? rows : null;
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
    const r = (await this.db.rpc('space_soft_delete', { p_space: id })) as R<null>;
    raiseRpc(r.error);
    check(r);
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
  async getCategoriesByIds(u: string, ids: string[]) {
    if (!ids.length) return [];
    return (check(
      await this.db
        .from('category')
        .select('*')
        .eq('user_id', u)
        .in('id', ids)
        .is('deleted_at', null),
    ) ?? []) as CategoryRow[];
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
  // delete_all 与空分类仍单表软删：category_delete_move 只负责迁到目标分类并软删源分类。
  async softDeleteCategory(u: string, id: string) {
    check(
      await this.db
        .from('category')
        .update({ deleted_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('id', id),
    );
  }
  async moveEntries(_u: string, from: string, to: string) {
    // 同一事务迁移未删条目并软删源分类。随后的 softDeleteCategory 对已删行是空更新。
    const r = (await this.db.rpc('category_delete_move', {
      p_category: from,
      p_target: to,
    })) as R<number>;
    raiseRpc(r.error);
    check(r);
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
    const r = (await this.db.rpc('category_reorder', {
      p_space: spaceId,
      p_ids: ids,
    })) as R<boolean>;
    // 集合不一致时抛 VALIDATION_ERROR（不返回 false）。details 与服务层 invalid 一致。
    raiseRpc(r.error, {
      VALIDATION_ERROR: () =>
        new HttpError('VALIDATION_ERROR', '参数不正确', {
          field: 'category_ids',
          reason: 'must_match_space_categories',
        }),
    });
    return check(r) === true;
  }
}
