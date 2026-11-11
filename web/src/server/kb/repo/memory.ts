import { TERMS_VERSION } from '@/lib/terms';
import type {
  OnboardingPlan,
  CategoryRow,
  CitationRow,
  ConversationQuery,
  ConversationRow,
  EmbeddingRow,
  EntryQuery,
  EntryRow,
  EventRow,
  ChatBeginInput,
  ChatBeginResult,
  ChatBridgeJob,
  ChatEnqueueResult,
  ChatFinishResult,
  ChatStopResult,
  MessageInsert,
  MessageRow,
  OrganizeOutput,
  OrganizeTaskRow,
  OrganizeTaskType,
  ProfileRow,
  JobprepRetryReservation,
  QuotaSettle,
  QuotaUsageRow,
  Repo,
  SearchHitRow,
  SearchQuery,
  SpaceRow,
  UploadTextRow,
} from './types';
import { shouldLogWarn80 } from '@/lib/quota-warn';
import { resolveQaDailyLimit } from '../../testConfig/resolve.js';
import { UniqueViolation } from './types';

/** 低于此值的余弦不算语义命中（对齐 rag_no_basis_threshold.hybrid；mock 向量近正交）。 */
const VEC_MIN = 0.35;

/** 正文子串对齐 ilike；仅标签命中按不区分大小写相等，给固定分。 */
function keywordScore(e: EntryRow, query: string): number {
  const q = query.toLowerCase();
  if (!q) return 0;
  const text = `${e.title}\n${e.question ?? ''}\n${e.content_md ?? ''}`.toLowerCase();
  if (text.includes(q)) return Math.min(1, q.length / Math.max(text.length, 1));
  return e.tags.some((t) => t.toLowerCase() === q) ? 0.9 : 0;
}

function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/** 内存实现：单测与本地 mock 用，语义对齐 schema（软删除、名称部分唯一索引、乐观锁）。 */
export class MemoryRepo implements Repo {
  profiles = new Map<string, ProfileRow>();
  publicConfig: Record<string, unknown> = {
    wechat_login_enabled: false,
    terms_version: TERMS_VERSION,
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
  /** 失败步重试账本。跟实例走，不放模块级 Map。 */
  jobprepRetries: JobprepRetryReservation[] = [];
  warns = new Map<string, string[]>();
  events: EventRow[] = [];
  spaces: SpaceRow[] = [];
  categories: CategoryRow[] = [];
  entries: EntryRow[] = [];
  embeddings: EmbeddingRow[] = [];
  files: UploadTextRow[] = [];
  conversations: ConversationRow[] = [];
  messages: MessageRow[] = [];
  /** 停止意图。TTL 清理不在本任务。 */
  stopIntents: { user_id: string; client_key: string }[] = [];
  /** 测试用桥接任务。发送路径本身不写这里；enqueueChatJob 才写。 */
  bridgeJobs: ChatBridgeJob[] = [];
  tasks: OrganizeTaskRow[] = [];
  /** entry_id → embedding_retry。失败 +1；不放进 Entry 响应。 */
  embeddingRetry = new Map<string, number>();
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

  featureQuestionsEnabled = false;
  featureP1bEnabled = false;
  featureP1dEnabled = false;
  entriesMax: number | null = null;
  async getPrepSectionFlags() {
    return {
      feature_p1_1b_enabled: this.featureP1bEnabled === true,
      feature_p1_1d_enabled: this.featureP1dEnabled === true,
    };
  }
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
    const limits = { ...this.quotaDefaults, ...(this.quotaOverrides.get(u) ?? {}) };
    limits.qa_daily = await resolveQaDailyLimit(u, limits.qa_daily);
    return limits;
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
  async countJdAnalyzeStepRetries(
    userId: string,
    since: string,
    until: string,
    jobCardId?: string,
  ): Promise<number> {
    return this.events.filter((event) => {
      if (event.user_id !== userId || event.name !== 'jd_analyze_step_retry') return false;
      const at = event.created_at;
      if (!at || at < since || at >= until) return false;
      return jobCardId === undefined || event.props.job_card_id === jobCardId;
    }).length;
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
  async getCategoriesByIds(u: string, ids: string[]) {
    if (!ids.length) return [];
    const set = new Set(ids);
    return this.live(this.categories, u).filter((c) => set.has(c.id));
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
  async getEntriesByIds(u: string, ids: string[]) {
    if (!ids.length) return [];
    const set = new Set(ids);
    return this.live(this.entries, u).filter((e) => set.has(e.id));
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

  async upsertEmbedding(row: EmbeddingRow) {
    const i = this.embeddings.findIndex(
      (e) =>
        e.entry_id === row.entry_id && e.chunk_index === row.chunk_index && e.model === row.model,
    );
    if (i >= 0) this.embeddings[i] = row;
    else this.embeddings.push(row);
  }
  async setEmbeddingStatus(
    u: string,
    id: string,
    status: EntryRow['embedding_status'],
    retryDelta = 0,
  ) {
    const e = await this.getEntry(u, id);
    if (!e) return null;
    e.embedding_status = status;
    if (retryDelta) this.embeddingRetry.set(id, (this.embeddingRetry.get(id) ?? 0) + retryDelta);
    return e;
  }
  async getEmbeddingRetry(u: string, id: string) {
    const e = await this.getEntry(u, id);
    if (!e) return null;
    return this.embeddingRetry.get(id) ?? 0;
  }

  /** 只检 active、未删除。语义分与 0005 一样按 0.4/0.6 混合；分页前算 total。 */
  async searchEntries(u: string, q: SearchQuery) {
    const space = q.space_ids?.length ? new Set(q.space_ids) : null;
    const cat = q.category_ids?.length ? new Set(q.category_ids) : null;
    const rows = this.live(this.entries, u).filter(
      (e) =>
        e.status === 'active' &&
        (!space || space.has(e.space_id)) &&
        (!cat || cat.has(e.category_id)) &&
        (!q.tags?.length || q.tags.every((t) => e.tags.includes(t))) &&
        (!q.difficulty || e.difficulty === q.difficulty),
    );
    const ranked: (SearchHitRow & { updated_at: string })[] = [];
    for (const e of rows) {
      const kw = q.mode === 'semantic' ? 0 : keywordScore(e, q.query);
      let vec = 0;
      const queryVec = q.mode === 'keyword' ? null : q.query_vec;
      if (queryVec) {
        for (const emb of this.embeddings) {
          if (emb.entry_id !== e.id || emb.model !== q.model) continue;
          const c = cosine(emb.embedding, queryVec);
          if (c > vec) vec = c;
        }
        if (vec < VEC_MIN) vec = 0;
      }
      if (kw === 0 && vec === 0) continue;
      ranked.push({
        entry_id: e.id,
        kw_score: kw,
        vec_score: vec,
        score: 0.4 * kw + 0.6 * vec,
        updated_at: e.updated_at,
      });
    }
    ranked.sort((a, b) => {
      const byTime = b.updated_at.localeCompare(a.updated_at);
      const byScore = b.score - a.score || byTime || a.entry_id.localeCompare(b.entry_id);
      return q.sort === 'updated' ? byTime || byScore : byScore;
    });
    const hits = ranked.slice(q.offset, q.offset + q.limit).map((h) => ({
      entry_id: h.entry_id,
      kw_score: h.kw_score,
      vec_score: h.vec_score,
      score: h.score,
    }));
    return { hits, total: ranked.length };
  }

  private usageRows(u: string, date: string): QuotaUsageRow[] {
    const k = `${u}:${date}`;
    let rows = this.usage.get(k);
    if (!rows) {
      rows = [];
      this.usage.set(k, rows);
    }
    return rows;
  }

  async reserveQuota(u: string, key: string, date: string): Promise<boolean> {
    const limit = (await this.getQuotaLimits(u))[key] ?? 0;
    const rows = this.usageRows(u, date);
    let row = rows.find((r) => r.key === key);
    const used = row?.used ?? 0;
    const reserved = row?.reserved ?? 0;
    if (used + reserved >= limit) return false;
    if (!row) {
      row = { key, used: 0, reserved: 0 };
      rows.push(row);
    }
    row.reserved += 1;
    return true;
  }

  async settleQuota(u: string, key: string, date: string, limit: number): Promise<QuotaSettle> {
    const rows = this.usageRows(u, date);
    let row = rows.find((r) => r.key === key);
    if (!row) {
      row = { key, used: 0, reserved: 0 };
      rows.push(row);
    }
    row.reserved = Math.max(0, row.reserved - 1);
    row.used += 1;
    const wk = `${u}:${date}`;
    const kinds = this.warns.get(wk) ?? [];
    let warn80 = false;
    if (shouldLogWarn80(row.used, limit, kinds.includes(key))) {
      kinds.push(key);
      this.warns.set(wk, kinds);
      warn80 = true;
    }
    return { remaining: Math.max(0, limit - row.used - row.reserved), warn80 };
  }

  async releaseQuota(u: string, key: string, date: string): Promise<void> {
    const row = this.usage.get(`${u}:${date}`)?.find((r) => r.key === key);
    if (!row) return;
    row.reserved = Math.max(0, row.reserved - 1);
  }

  async getJobprepRetryReservation(
    userId: string,
    jobCardId: string,
  ): Promise<JobprepRetryReservation | null> {
    const row = this.jobprepRetries.find(
      (item) => item.userId === userId && item.jobCardId === jobCardId,
    );
    return row ? { ...row } : null;
  }

  async saveJobprepRetryReservation(row: JobprepRetryReservation): Promise<void> {
    const copy = { ...row };
    const index = this.jobprepRetries.findIndex((item) => item.jobCardId === row.jobCardId);
    if (index < 0) this.jobprepRetries.push(copy);
    else this.jobprepRetries[index] = copy;
  }

  async getUploadTexts(u: string, ids: string[]): Promise<UploadTextRow[]> {
    if (!ids.length) return [];
    const set = new Set(ids);
    return this.files.filter((f) => f.user_id === u && set.has(f.id));
  }

  async insertOrganizeTask(row: {
    user_id: string;
    type: OrganizeTaskType;
    input_ref: Record<string, unknown>;
    output: OrganizeOutput;
    model: string | null;
    status?: OrganizeTaskRow['status'];
    error?: string | null;
  }): Promise<OrganizeTaskRow> {
    const now = this.ts();
    const status = row.status ?? 'succeeded';
    const t: OrganizeTaskRow = {
      id: this.id(),
      user_id: row.user_id,
      type: row.type,
      input_ref: row.input_ref,
      output: JSON.parse(JSON.stringify(row.output)) as OrganizeOutput,
      status,
      error: status === 'succeeded' ? null : (row.error ?? null),
      model: row.model,
      created_at: now,
      finished_at: status === 'running' ? null : now,
    };
    this.tasks.push(t);
    return t;
  }

  async updateOrganizeTask(
    u: string,
    id: string,
    patch: {
      type?: OrganizeTaskType;
      output?: OrganizeOutput;
      status?: OrganizeTaskRow['status'];
      error?: string | null;
      model?: string | null;
    },
  ): Promise<OrganizeTaskRow | null> {
    const t = await this.getOrganizeTask(u, id);
    if (!t) return null;
    if (patch.type) t.type = patch.type;
    if (patch.output) t.output = JSON.parse(JSON.stringify(patch.output)) as OrganizeOutput;
    if (patch.status) t.status = patch.status;
    if (patch.error !== undefined) t.error = patch.error;
    if (patch.model !== undefined) t.model = patch.model;
    if (t.status === 'succeeded') t.error = null;
    if (patch.status === 'running') t.finished_at = null;
    else if (patch.status === 'succeeded' || patch.status === 'failed') t.finished_at = this.ts();
    return t;
  }

  async getOrganizeTask(u: string, id: string) {
    return this.tasks.find((t) => t.user_id === u && t.id === id) ?? null;
  }

  async listUnconfirmedOrganizeTasks(u: string) {
    return this.tasks
      .filter(
        (t) =>
          t.user_id === u &&
          t.status === 'succeeded' &&
          t.output.confirmed !== true &&
          (t.type === 'organize' || t.type === 'split' || t.type === 'reading_to_entry'),
      )
      .slice()
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  }

  async latestOpenOrganizeTask(u: string) {
    return (
      this.tasks
        .filter(
          (t) =>
            t.user_id === u &&
            (t.status === 'running' || t.status === 'failed') &&
            t.output.confirmed !== true &&
            (t.type === 'organize' || t.type === 'split' || t.type === 'reading_to_entry'),
        )
        .slice()
        .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0] ??
      null
    );
  }

  async markOrganizeConfirmed(u: string, id: string) {
    const t = await this.getOrganizeTask(u, id);
    if (!t || t.output.confirmed) return false;
    t.output = { ...t.output, confirmed: true };
    return true;
  }

  async insertConversation(
    row: Omit<ConversationRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>,
  ) {
    const now = this.ts();
    const c: ConversationRow = {
      ...row,
      id: this.id(),
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.conversations.push(c);
    return c;
  }

  async listConversations(u: string, q: ConversationQuery) {
    let rows = this.conversations.filter(
      (c) => c.user_id === u && !c.deleted_at && c.type === q.type,
    );
    if (q.text) {
      const n = q.text.toLowerCase();
      const hit = new Set(
        this.messages
          .filter((m) => m.user_id === u && m.content.toLowerCase().includes(n))
          .map((m) => m.conversation_id),
      );
      rows = rows.filter(
        (c) =>
          (c.title ?? '').toLowerCase().includes(n) ||
          (c.book_title ?? '').toLowerCase().includes(n) ||
          (c.book_author ?? '').toLowerCase().includes(n) ||
          hit.has(c.id),
      );
    }
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id));
    if (q.after) {
      const after = q.after;
      rows = rows.filter((c) => {
        const cmp = c.updated_at.localeCompare(after.key) || c.id.localeCompare(after.id);
        return cmp < 0;
      });
    }
    return rows.slice(0, q.limit);
  }

  async getConversation(u: string, id: string) {
    return this.conversations.find((c) => c.user_id === u && c.id === id && !c.deleted_at) ?? null;
  }

  async updateConversation(
    u: string,
    id: string,
    patch: Partial<Pick<ConversationRow, 'title' | 'use_kb' | 'space_scope'>>,
  ) {
    const c = await this.getConversation(u, id);
    if (!c) return null;
    Object.assign(c, patch, { updated_at: this.ts() });
    return c;
  }

  async softDeleteConversation(u: string, id: string) {
    const c = await this.getConversation(u, id);
    if (!c) return false;
    c.deleted_at = this.ts();
    return true;
  }

  async insertMessage(row: MessageInsert) {
    return this.insertRow(row);
  }

  private insertRow(row: MessageInsert): MessageRow {
    // 与 SupabaseChatRepo 相同：会话须 id 与 user_id 都对上，否则 db error 42501。
    const owned = this.conversations.find(
      (x) => x.id === row.conversation_id && x.user_id === row.user_id,
    );
    if (!owned) throw new Error('db error 42501');
    const now = this.ts();
    const citations: CitationRow[] = row.citations.map((c) => ({ ...c }));
    const m: MessageRow = {
      client_key: null,
      qa_hold: 'none',
      qa_hold_date: null,
      ...row,
      citations,
      id: this.id(),
      created_at: now,
    };
    this.messages.push(m);
    if (!owned.deleted_at) owned.updated_at = now;
    return m;
  }

  private qaCell(u: string, date: string) {
    const rows = this.usageRows(u, date);
    return rows.find((r) => r.key === 'qa_daily') ?? null;
  }

  private touchTitle(conv: ConversationRow, title: string) {
    if ((conv.title == null || conv.title.trim() === '') && title !== '') conv.title = title;
    conv.updated_at = this.ts();
  }

  /** 同步临界区，避免单测在 await 处交错。 */
  beginUserMessage(input: ChatBeginInput): Promise<ChatBeginResult> {
    return Promise.resolve(this.beginSync(input));
  }

  private beginSync(input: ChatBeginInput): ChatBeginResult {
    const conv = this.conversations.find(
      (c) => c.id === input.conversation_id && c.user_id === input.user_id && !c.deleted_at,
    );
    if (!conv) throw new Error('db error 42501');
    const existing = this.messages.find(
      (m) => m.user_id === input.user_id && m.client_key === input.client_key,
    );
    const usedNow = () => this.qaCell(input.user_id, input.quota_date)?.used ?? 0;
    if (existing) {
      return {
        created: false,
        stopped: false,
        quota_exceeded: false,
        used: usedNow(),
        message: existing,
      };
    }
    if (
      this.stopIntents.some((s) => s.user_id === input.user_id && s.client_key === input.client_key)
    ) {
      const message = this.insertRow({
        conversation_id: input.conversation_id,
        user_id: input.user_id,
        role: 'user',
        content: input.content,
        citations: [],
        no_kb_hit: false,
        card_type: null,
        card_payload: null,
        feedback: null,
        model: null,
        tokens_in: 0,
        tokens_out: 0,
        status: 'failed',
        client_key: input.client_key,
        qa_hold: 'none',
        qa_hold_date: null,
      });
      this.touchTitle(conv, input.title);
      return { created: true, stopped: true, quota_exceeded: false, used: 0, message };
    }
    if (input.quota_limit <= 0) {
      return { created: false, stopped: false, quota_exceeded: true, used: 0, message: null };
    }
    const rows = this.usageRows(input.user_id, input.quota_date);
    let cell = rows.find((r) => r.key === 'qa_daily');
    const used = cell?.used ?? 0;
    const reserved = cell?.reserved ?? 0;
    if (used + reserved >= input.quota_limit) {
      return { created: false, stopped: false, quota_exceeded: true, used, message: null };
    }
    if (!cell) {
      cell = { key: 'qa_daily', used: 0, reserved: 0 };
      rows.push(cell);
    }
    cell.reserved += 1;
    const message = this.insertRow({
      conversation_id: input.conversation_id,
      user_id: input.user_id,
      role: 'user',
      content: input.content,
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 0,
      tokens_out: 0,
      status: 'ok',
      client_key: input.client_key,
      qa_hold: 'held',
      qa_hold_date: input.quota_date,
    });
    this.touchTitle(conv, input.title);
    return { created: true, stopped: false, quota_exceeded: false, used: cell.used, message };
  }

  chatStop(userId: string, clientKey: string): Promise<ChatStopResult> {
    return Promise.resolve(this.stopSync(userId, clientKey));
  }

  private stopSync(userId: string, clientKey: string): ChatStopResult {
    const message = this.messages.find((m) => m.user_id === userId && m.client_key === clientKey);
    if (!message) {
      this.noteIntent(userId, clientKey);
      return { status: 'cancelled', message_id: null };
    }
    const job = this.bridgeJobs.find((j) => j.idempotency_key === message.id);
    if (job && (job.status === 'queued' || job.status === 'running')) {
      job.status = 'cancelled';
      job.claimed_by = null;
      job.claim_expires_at = null;
      this.finishSync(userId, message.id, 0, false);
      message.status = 'failed';
      return { status: 'cancelled', message_id: message.id };
    }
    if (job) return { status: job.status, message_id: message.id };
    if (message.qa_hold === 'settled') return { status: 'succeeded', message_id: message.id };
    if (message.qa_hold === 'released' && message.status === 'ok') {
      return { status: 'failed', message_id: message.id };
    }
    this.noteIntent(userId, clientKey);
    if (message.status === 'failed' && message.qa_hold !== 'held') {
      return { status: 'cancelled', message_id: message.id };
    }
    this.finishSync(userId, message.id, 0, false);
    message.status = 'failed';
    return { status: 'cancelled', message_id: message.id };
  }

  finishMessageQuota(
    userId: string,
    messageId: string,
    limit: number,
    commit: boolean,
  ): Promise<ChatFinishResult> {
    return Promise.resolve(this.finishSync(userId, messageId, limit, commit));
  }

  private finishSync(
    userId: string,
    messageId: string,
    limit: number,
    commit: boolean,
  ): ChatFinishResult {
    const message = this.messages.find((m) => m.user_id === userId && m.id === messageId);
    const cell = message?.qa_hold_date ? this.qaCell(userId, message.qa_hold_date) : null;
    const remaining = () => Math.max(0, limit - (cell?.used ?? 0) - (cell?.reserved ?? 0));
    if (!message || message.qa_hold !== 'held') {
      return { applied: false, remaining: remaining(), warn80: false };
    }
    if (cell) {
      cell.reserved = Math.max(0, cell.reserved - 1);
      if (commit) cell.used += 1;
    }
    message.qa_hold = commit ? 'settled' : 'released';
    let warn80 = false;
    if (commit && message.qa_hold_date) {
      const wk = `${userId}:${message.qa_hold_date}`;
      const kinds = this.warns.get(wk) ?? [];
      if (shouldLogWarn80(cell?.used ?? 0, limit, kinds.includes('qa_daily'))) {
        kinds.push('qa_daily');
        this.warns.set(wk, kinds);
        warn80 = true;
      }
    }
    return { applied: true, remaining: remaining(), warn80 };
  }

  enqueueChatJob(
    idempotencyKey: string,
    kind: 'qa' | 'chat',
    payload: unknown,
  ): Promise<ChatEnqueueResult> {
    return Promise.resolve(this.enqueueSync(idempotencyKey, kind, payload));
  }

  private enqueueSync(
    idempotencyKey: string,
    kind: 'qa' | 'chat',
    payload: unknown,
  ): ChatEnqueueResult {
    void payload;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      idempotencyKey,
    );
    const message = uuid ? this.messages.find((m) => m.id === idempotencyKey) : undefined;
    if (!message) return { created: false, stopped: false, fallback: true, job_id: null };
    const existing = this.bridgeJobs.find((j) => j.idempotency_key === idempotencyKey);
    if (existing) return { created: false, stopped: false, fallback: false, job_id: existing.id };
    const stopped =
      !!message.client_key &&
      this.stopIntents.some(
        (s) => s.user_id === message.user_id && s.client_key === message.client_key,
      );
    if (stopped) {
      this.finishSync(message.user_id, message.id, 0, false);
      message.status = 'failed';
      return { created: false, stopped: true, fallback: false, job_id: null };
    }
    if (
      message.status === 'failed' ||
      message.qa_hold === 'released' ||
      message.qa_hold === 'settled'
    ) {
      return {
        created: false,
        stopped: message.status === 'failed' || message.qa_hold === 'released',
        fallback: false,
        job_id: null,
      };
    }
    const job: ChatBridgeJob = {
      id: this.id(),
      idempotency_key: idempotencyKey,
      kind,
      status: 'queued',
      result: null,
      claimed_by: null,
      claim_expires_at: null,
    };
    this.bridgeJobs.push(job);
    return { created: true, stopped: false, fallback: false, job_id: job.id };
  }

  private noteIntent(userId: string, clientKey: string) {
    if (!this.stopIntents.some((s) => s.user_id === userId && s.client_key === clientKey)) {
      this.stopIntents.push({ user_id: userId, client_key: clientKey });
    }
  }

  async listMessages(u: string, conversationId: string) {
    return this.messages
      .filter((m) => m.user_id === u && m.conversation_id === conversationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }

  async getMessage(u: string, id: string) {
    return this.messages.find((m) => m.user_id === u && m.id === id) ?? null;
  }

  async setMessageFeedback(u: string, id: string, feedback: 'up' | 'down' | null) {
    const m = await this.getMessage(u, id);
    if (!m) return false;
    m.feedback = feedback;
    return true;
  }
}
