import type {
  OnboardingPlan,
  CategoryRow,
  EntryQuery,
  EntryRow,
  EventRow,
  ProfileRow,
  QuotaUsageRow,
  Repo,
  SpaceRow,
} from './types';
import { UniqueViolation } from './types';

/** 内存实现：单测与本地 mock 用，语义对齐 schema（软删除、名称部分唯一索引、乐观锁）。 */
export class MemoryRepo implements Repo {
  profiles = new Map<string, ProfileRow>();
  avatars = new Map<string, string>(); // `${userId}:${fileId}` -> url
  publicConfig: Record<string, unknown> = {
    wechat_login_enabled: false,
    terms_version: '2026-10-v1',
    resume_upload_enabled: true,
  };
  quotaDefaults: Record<string, number> = {
    qa_daily: 50,
    organize_daily: 30,
    jobprep_daily: 10,
    questions_daily: 5,
    ppt_daily: 3,
    export_daily: 5,
  };
  quotaOverrides = new Map<string, Record<string, number>>();
  usage = new Map<string, QuotaUsageRow[]>(); // `${userId}:${date}`
  warns = new Map<string, string[]>();
  events: EventRow[] = [];
  spaces: SpaceRow[] = [];
  categories: CategoryRow[] = [];
  entries: EntryRow[] = [];
  private t = Date.parse('2026-10-28T00:00:00Z');

  private id(): string {
    return crypto.randomUUID();
  }
  private ts(): string {
    this.t += 1000;
    return new Date(this.t).toISOString();
  }

  async getProfile(u: string) {
    return this.profiles.get(u) ?? null;
  }
  async updateProfile(u: string, patch: Partial<ProfileRow>) {
    const p = this.profiles.get(u);
    if (!p) throw new Error('profile missing');
    Object.assign(p, patch);
    return p;
  }
  async resolveAvatarUrl(u: string, f: string) {
    return this.avatars.get(`${u}:${f}`) ?? null;
  }

  featureQuestionsEnabled = false;
  entriesMax: number | null = null;
  async getEntriesMax() {
    return this.entriesMax;
  }
  async getFeatureQuestionsEnabled() {
    return this.featureQuestionsEnabled;
  }
  async getPublicConfig() {
    return { ...this.publicConfig };
  }
  async getQuotaLimits(u: string) {
    return { ...this.quotaDefaults, ...(this.quotaOverrides.get(u) ?? {}) };
  }
  async getQuotaUsage(u: string, d: string) {
    return this.usage.get(`${u}:${d}`) ?? [];
  }
  async getQuotaWarnKinds(u: string, d: string) {
    return this.warns.get(`${u}:${d}`) ?? [];
  }
  async insertEvents(rows: EventRow[]) {
    this.events.push(...rows);
  }

  private live<T extends { deleted_at: string | null; user_id: string }>(xs: T[], u: string) {
    return xs.filter((x) => x.user_id === u && !x.deleted_at);
  }
  private checkSpaceName(u: string, name: string, exceptId?: string) {
    if (this.live(this.spaces, u).some((s) => s.name === name && s.id !== exceptId))
      throw new UniqueViolation();
  }
  private checkCatName(spaceId: string, name: string, exceptId?: string) {
    if (
      this.categories.some(
        (c) => !c.deleted_at && c.space_id === spaceId && c.name === name && c.id !== exceptId,
      )
    )
      throw new UniqueViolation();
  }

  async completeOnboarding(u: string, plan: OnboardingPlan) {
    const p = this.profiles.get(u);
    if (!p || p.onboarded) return null;
    const out: SpaceRow[] = [];
    for (const [i, sp] of plan.spaces.entries()) {
      const s = await this.insertSpace({
        user_id: u,
        name: sp.name,
        type: sp.type,
        role_key: sp.role_key,
        description: null,
        icon: null,
        sort: i,
        is_system: sp.is_system,
      });
      for (const [j, name] of sp.categories.entries()) {
        await this.insertCategory({ user_id: u, space_id: s.id, parent_id: null, name, sort: j });
      }
      out.push(s);
    }
    Object.assign(p, { onboarded: true, target_roles: plan.roles });
    return out;
  }
  async listSpaces(u: string) {
    return this.live(this.spaces, u).sort(
      (a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at),
    );
  }
  async getSpace(u: string, id: string) {
    return this.live(this.spaces, u).find((s) => s.id === id) ?? null;
  }
  async insertSpace(row: Omit<SpaceRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>) {
    this.checkSpaceName(row.user_id, row.name);
    const now = this.ts();
    const s: SpaceRow = {
      ...row,
      id: this.id(),
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.spaces.push(s);
    return s;
  }
  async updateSpace(u: string, id: string, patch: Partial<SpaceRow>) {
    const s = (await this.getSpace(u, id))!;
    if (patch.name !== undefined) this.checkSpaceName(u, patch.name, id);
    Object.assign(s, patch, { updated_at: this.ts() });
    return s;
  }
  async softDeleteSpace(u: string, id: string) {
    const now = this.ts();
    for (const x of [
      ...this.spaces.filter((s) => s.id === id),
      ...this.categories.filter((c) => c.space_id === id),
      ...this.entries.filter((e) => e.space_id === id),
    ]) {
      if (x.user_id === u && !x.deleted_at) x.deleted_at = now;
    }
  }

  async listCategories(u: string, spaceId: string) {
    return this.live(this.categories, u)
      .filter((c) => c.space_id === spaceId)
      .sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));
  }
  async getCategory(u: string, id: string) {
    return this.live(this.categories, u).find((c) => c.id === id) ?? null;
  }
  async insertCategory(row: Omit<CategoryRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>) {
    this.checkCatName(row.space_id, row.name);
    const now = this.ts();
    const c: CategoryRow = {
      ...row,
      id: this.id(),
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.categories.push(c);
    return c;
  }
  async updateCategory(u: string, id: string, patch: Partial<CategoryRow>) {
    const c = (await this.getCategory(u, id))!;
    if (patch.name !== undefined) this.checkCatName(c.space_id, patch.name, id);
    Object.assign(c, patch, { updated_at: this.ts() });
    return c;
  }
  async softDeleteCategory(u: string, id: string) {
    const c = await this.getCategory(u, id);
    if (c) c.deleted_at = this.ts();
  }
  async moveEntries(u: string, from: string, to: string) {
    const target = (await this.getCategory(u, to))!;
    for (const e of this.live(this.entries, u))
      if (e.category_id === from)
        Object.assign(e, { category_id: to, space_id: target.space_id, updated_at: this.ts() });
  }
  async softDeleteEntriesInCategory(u: string, cat: string) {
    const now = this.ts();
    for (const e of this.live(this.entries, u)) if (e.category_id === cat) e.deleted_at = now;
  }

  async countEntries(u: string, by: { spaceId?: string; categoryId?: string }) {
    return this.live(this.entries, u).filter(
      (e) =>
        (!by.spaceId || e.space_id === by.spaceId) &&
        (!by.categoryId || e.category_id === by.categoryId),
    ).length;
  }
  async listEntries(u: string, q: EntryQuery) {
    const key = (e: EntryRow) =>
      q.sort === 'title_asc' ? e.title : q.sort === 'created_desc' ? e.created_at : e.updated_at;
    const asc = q.sort === 'title_asc';
    const cmp = (a: EntryRow, b: EntryRow) => {
      const c = key(a).localeCompare(key(b)) || a.id.localeCompare(b.id);
      return asc ? c : -c;
    };
    let rows = this.live(this.entries, u)
      .filter(
        (e) =>
          (!q.space_id || e.space_id === q.space_id) &&
          (!q.category_id || e.category_id === q.category_id) &&
          (!q.tag || e.tags.includes(q.tag)) &&
          (!q.difficulty || e.difficulty === q.difficulty) &&
          (!q.status || e.status === q.status),
      )
      .sort(cmp);
    if (q.after) {
      const a = q.after;
      rows = rows.filter((e) => {
        const c = key(e).localeCompare(a.key) || e.id.localeCompare(a.id);
        return asc ? c > 0 : c < 0;
      });
    }
    return rows.slice(0, q.limit);
  }
  async getEntry(u: string, id: string) {
    return this.live(this.entries, u).find((e) => e.id === id) ?? null;
  }
  async insertEntry(
    row: Omit<
      EntryRow,
      'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
    >,
  ) {
    const now = this.ts();
    const e: EntryRow = {
      ...row,
      id: this.id(),
      version: 1,
      embedding_status: 'pending',
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.entries.push(e);
    return e;
  }
  async insertEntryCapped(row: Parameters<MemoryRepo['insertEntry']>[0], max: number | null) {
    if (max !== null && (await this.countEntries(row.user_id, {})) >= max)
      return 'limit_exceeded' as const;
    return this.insertEntry(row);
  }
  async reorderCategories(u: string, spaceId: string, ids: string[]) {
    const cats = await this.listCategories(u, spaceId);
    const set = new Set(ids);
    if (set.size !== ids.length || set.size !== cats.length || !cats.every((c) => set.has(c.id)))
      return false;
    for (const [i, id] of ids.entries()) cats.find((c) => c.id === id)!.sort = i;
    return true;
  }
  async updateEntry(u: string, id: string, version: number, patch: Partial<EntryRow>) {
    const e = await this.getEntry(u, id);
    if (!e || e.version !== version) return null;
    Object.assign(e, patch, { version: e.version + 1, updated_at: this.ts() });
    return e;
  }
  async softDeleteEntry(u: string, id: string) {
    const e = await this.getEntry(u, id);
    if (!e) return false;
    e.deleted_at = this.ts();
    return true;
  }
}
