/** 数据访问端口：行结构对齐 db/schema.sql v2.2。Supabase 实现在 ./supabase（EntriesRepo + RestRepo）。 */
export type RoleKey = 'bigdata' | 'data_dev' | 'dw';
export type SpaceType = 'role' | 'reading' | 'custom';
export type Difficulty = 'junior' | 'mid' | 'senior';
export type EntryStatus = 'draft' | 'organizing' | 'pending_confirm' | 'active';
export type EntrySource = 'manual' | 'paste' | 'file' | 'ai' | 'reading' | 'interview';

export interface ProfileRow {
  id: string;
  email: string;
  nickname: string | null;
  avatar_url: string | null;
  avatar_file_id: string | null;
  target_roles: RoleKey[];
  onboarded: boolean;
  status: 'active' | 'disabled';
  created_at: string;
}
export interface SpaceRow {
  id: string;
  user_id: string;
  name: string;
  type: SpaceType;
  role_key: RoleKey | null;
  description: string | null;
  icon: string | null;
  sort: number;
  is_system: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface CategoryRow {
  id: string;
  space_id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface EntryRow {
  id: string;
  user_id: string;
  space_id: string;
  category_id: string;
  title: string;
  question: string | null;
  key_points: string[];
  content_md: string | null;
  tags: string[];
  difficulty: Difficulty | null;
  source_type: EntrySource;
  source_ref_id: string | null;
  status: EntryStatus;
  embedding_status: 'pending' | 'done' | 'failed';
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface QuotaUsageRow {
  key: string;
  used: number;
  reserved: number;
}
export interface EventRow {
  user_id: string | null;
  anon_id: string | null;
  name: string;
  props: Record<string, unknown>;
  page: string | null;
  client_ts: string | null;
  /** 缺省时由数据库 now() 填写。重试次数按这个时刻的上海日归桶。 */
  created_at?: string;
}

export interface EmbeddingRow {
  entry_id: string;
  chunk_index: number;
  user_id: string;
  space_id: string;
  chunk_text: string;
  model: string;
  embedding: number[];
}

export type SearchMode = 'hybrid' | 'keyword' | 'semantic';
export type SearchSort = 'relevance' | 'updated';
/** 检索端口入参。query_vec 由服务层填入；关键词或降级时为 null。 */
export interface SearchQuery {
  query: string;
  mode: SearchMode;
  space_ids?: string[];
  category_ids?: string[];
  tags?: string[];
  difficulty?: Difficulty;
  sort: SearchSort;
  offset: number;
  limit: number;
  query_vec: number[] | null;
  model: string;
}
export interface SearchHitRow {
  entry_id: string;
  kw_score: number;
  vec_score: number;
  score: number;
}

export type ConvType = 'chat' | 'qa' | 'reading';
export type OrganizeTaskType = 'organize' | 'split' | 'reading_to_entry';
export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type MsgRole = 'user' | 'assistant' | 'system';
export type MsgStatus = 'ok' | 'interrupted' | 'failed';
/** 问答预扣只记在 message 上。none 未占；held 占着；released 已释放；settled 已结算。 */
export type QaHold = 'none' | 'held' | 'released' | 'settled';

/** 会话引用范围（openapi Scope）。 */
export interface ScopeRow {
  mode: 'space' | 'categories' | 'all';
  space_id?: string;
  category_ids?: string[];
}
export interface UploadTextRow {
  id: string;
  user_id: string;
  purpose: 'entry' | 'reading' | 'resume' | 'jd';
  parse_status: 'pending' | 'done' | 'failed' | 'scanned_pdf';
  extracted_text: string | null;
  file_deleted_at: string | null;
}
export interface OrganizeDuplicate {
  item_index: number;
  entry_id: string;
  title: string;
}
export interface OrganizeOutput {
  original_text: string;
  items: Record<string, unknown>[];
  hint?: string;
  duplicates: OrganizeDuplicate[];
  confirmed?: boolean;
}
export interface OrganizeTaskRow {
  id: string;
  user_id: string;
  type: OrganizeTaskType;
  input_ref: Record<string, unknown>;
  output: OrganizeOutput;
  status: TaskStatus;
  error: string | null;
  model: string | null;
  created_at: string;
  finished_at: string | null;
}
export interface ConversationRow {
  id: string;
  user_id: string;
  type: ConvType;
  title: string | null;
  space_scope: ScopeRow;
  use_kb: boolean;
  book_title: string | null;
  book_author: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface ConversationQuery {
  type: ConvType;
  text?: string;
  limit: number;
  after?: { key: string; id: string };
}
export interface CitationRow {
  entry_id: string;
  title: string;
  snippet: string;
}
export interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: MsgRole;
  content: string;
  citations: CitationRow[];
  no_kb_hit: boolean;
  card_type: 'scope_confirm' | 'outline' | null;
  card_payload: Record<string, unknown> | null;
  feedback: 'up' | 'down' | null;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  status: MsgStatus;
  created_at: string;
  /** 前端 UUID v4。助手行和旧行为 null。不是消息 id，也不是 bridge 幂等键。 */
  client_key: string | null;
  qa_hold: QaHold;
  qa_hold_date: string | null;
}
/** 旧插入不传这三列。内存补默认；Supabase 省略则走库默认。 */
export type MessageInsert = Omit<
  MessageRow,
  'id' | 'created_at' | 'client_key' | 'qa_hold' | 'qa_hold_date'
> & {
  client_key?: string | null;
  qa_hold?: QaHold;
  qa_hold_date?: string | null;
};
export interface ChatBeginInput {
  conversation_id: string;
  user_id: string;
  content: string;
  client_key: string;
  title: string;
  quota_date: string;
  quota_limit: number;
}
export interface ChatBeginResult {
  created: boolean;
  stopped: boolean;
  quota_exceeded: boolean;
  used: number;
  message: MessageRow | null;
}
export interface ChatStopResult {
  status: string;
  message_id: string | null;
}
export interface ChatFinishResult {
  applied: boolean;
  remaining: number;
  warn80: boolean;
}
export interface ChatEnqueueResult {
  created: boolean;
  stopped: boolean;
  fallback: boolean;
  job_id: string | null;
}
/** 内存里的桥接任务。幂等键是用户消息 id。 */
export interface ChatBridgeJob {
  id: string;
  idempotency_key: string;
  kind: 'qa' | 'chat';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  result: unknown;
  claimed_by: string | null;
  claim_expires_at: string | null;
}
export interface QuotaSettle {
  remaining: number;
  warn80: boolean;
}

/** 0002 quota_reservation.release_reason。 */
export type ReservationReleaseReason =
  | 'step1_failed'
  | 'expired'
  | 'card_deleted'
  | 'retry_exhausted'
  | 'retry_expired'
  | 'user_regenerate'
  | 'failed';

/**
 * 失败步重试账本，落在已有 quota_reservation。
 * 不走 quota_reserve：那次调用会再占 jobprep_daily。
 * startedExpiresAt 没有对应列，只留在进程缓存。
 */
export interface JobprepRetryReservation {
  id: string;
  userId: string;
  jobCardId: string;
  quotaDate: string;
  status: 'reserved' | 'settled' | 'released';
  phase: 'running' | 'awaiting_retry';
  leaseToken: string;
  /** ISO-8601，对齐 expires_at。 */
  expiresAt: string;
  step2FailedAt: string | null;
  releaseReason: ReservationReleaseReason | null;
}

export type EntrySort = 'updated_desc' | 'created_desc' | 'title_asc';
export interface EntryQuery {
  space_id?: string;
  category_id?: string;
  tag?: string;
  difficulty?: Difficulty;
  status?: EntryStatus;
  sort: EntrySort;
  limit: number;
  /** 上一页最后一行的 (排序键, id)，严格在其之后。 */
  after?: { key: string; id: string };
}

export interface OnboardingPlan {
  roles: RoleKey[];
  spaces: {
    name: string;
    type: SpaceType;
    role_key: RoleKey | null;
    is_system: boolean;
    categories: string[];
  }[];
}

export interface Repo {
  getProfile(userId: string): Promise<ProfileRow | null>;
  updateProfile(
    userId: string,
    patch: Partial<Pick<ProfileRow, 'nickname' | 'avatar_url' | 'avatar_file_id'>>,
  ): Promise<ProfileRow>;

  getPublicConfig(): Promise<Record<string, unknown>>;
  /** system_config.feature_questions_enabled（service_role 读取，只读）。 */
  getFeatureQuestionsEnabled(): Promise<boolean>;
  /** system_config.entries_max（service_role 读取）；未配置返回 null。 */
  getEntriesMax(): Promise<number | null>;
  /** quota_config：用户覆盖优先，否则全局默认。 */
  getQuotaLimits(userId: string): Promise<Record<string, number>>;
  getQuotaUsage(userId: string, date: string): Promise<QuotaUsageRow[]>;
  getQuotaWarnKinds(userId: string, date: string): Promise<string[]>;
  insertEvents(rows: EventRow[]): Promise<void>;
  /**
   * 数 event 表里 name=jd_analyze_step_retry、created_at 落在 [since, until) 的行。
   * 用户按 user_id。jobCardId 给出时再按 props.job_card_id。
   */
  countJdAnalyzeStepRetries(
    userId: string,
    since: string,
    until: string,
    jobCardId?: string,
  ): Promise<number>;

  /**
   * 首次引导原子落库：建空间 + 默认分类，置 profile.onboarded=true、target_roles。
   * 已引导过返回 null（不做任何写入）。Supabase 实现走 RPC（迁移草稿见汇报）。
   */
  completeOnboarding(userId: string, plan: OnboardingPlan): Promise<SpaceRow[] | null>;
  listSpaces(userId: string): Promise<SpaceRow[]>;
  getSpace(userId: string, id: string): Promise<SpaceRow | null>;
  insertSpace(
    row: Omit<SpaceRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>,
  ): Promise<SpaceRow>;
  updateSpace(userId: string, id: string, patch: Partial<SpaceRow>): Promise<SpaceRow>;
  /** 软删除空间及其分类、条目（同一事务）。 */
  softDeleteSpace(userId: string, id: string): Promise<void>;

  listCategories(userId: string, spaceId: string): Promise<CategoryRow[]>;
  getCategory(userId: string, id: string): Promise<CategoryRow | null>;
  /** 按 id 一次取出，供检索补 category_name，避免 N+1。 */
  getCategoriesByIds(userId: string, ids: string[]): Promise<CategoryRow[]>;
  insertCategory(
    row: Omit<CategoryRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>,
  ): Promise<CategoryRow>;
  updateCategory(userId: string, id: string, patch: Partial<CategoryRow>): Promise<CategoryRow>;
  softDeleteCategory(userId: string, id: string): Promise<void>;
  moveEntries(userId: string, fromCategoryId: string, toCategoryId: string): Promise<void>;
  softDeleteEntriesInCategory(userId: string, categoryId: string): Promise<void>;

  /** 未删除条目数，按空间 / 分类分组或总数。 */
  countEntries(userId: string, by: { spaceId?: string; categoryId?: string }): Promise<number>;
  /** 过滤 + 排序 + 游标分页；返回最多 limit 行。 */
  listEntries(userId: string, q: EntryQuery): Promise<EntryRow[]>;
  getEntry(userId: string, id: string): Promise<EntryRow | null>;
  getEntriesByIds(userId: string, ids: string[]): Promise<EntryRow[]>;
  insertEntry(
    row: Omit<
      EntryRow,
      'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
    >,
  ): Promise<EntryRow>;
  /** 带上限的原子插入（max=null 不限制）：超限返回 'limit_exceeded'，不插入。 */
  insertEntryCapped(
    row: Omit<
      EntryRow,
      'id' | 'created_at' | 'updated_at' | 'deleted_at' | 'version' | 'embedding_status'
    >,
    max: number | null,
  ): Promise<EntryRow | 'limit_exceeded'>;
  /** 原子保存分类顺序：ids 必须恰好是该空间全部未删除分类，否则返回 false 不改。 */
  reorderCategories(userId: string, spaceId: string, ids: string[]): Promise<boolean>;
  /** 乐观锁更新：version 不匹配返回 null；成功时 version+1。 */
  updateEntry(
    userId: string,
    id: string,
    version: number,
    patch: Partial<EntryRow>,
  ): Promise<EntryRow | null>;
  softDeleteEntry(userId: string, id: string): Promise<boolean>;

  /** memory 在分页前给出 total；Supabase 调 0011 search_entries_with_total，total 取返回列。 */
  searchEntries(userId: string, q: SearchQuery): Promise<{ hits: SearchHitRow[]; total: number }>;
  /** 按 (entry_id, chunk_index, model) 覆盖。Supabase 走 service_role。 */
  upsertEmbedding(row: EmbeddingRow): Promise<void>;
  /** 只改 embedding_status / embedding_retry，不动 version。retryDelta>0 时累加。 */
  setEmbeddingStatus(
    userId: string,
    entryId: string,
    status: EntryRow['embedding_status'],
    retryDelta?: number,
  ): Promise<EntryRow | null>;
  /** 读 embedding_retry。不进 Entry 响应。无此条目返回 null。 */
  getEmbeddingRetry(userId: string, entryId: string): Promise<number | null>;

  /**
   * 预留 1 次。used+reserved ≥ limit 时返回 false，不改额度。
   * qa_daily / organize_daily 不走 quota_reserve（该 RPC 只接受 jobprep/questions）。
   */
  reserveQuota(userId: string, key: string, date: string): Promise<boolean>;
  /**
   * 结算：reserved−1、used+1。首次达到 80% 返回 warn80（quota_warn_log 去重）。
   * limit 是受理时记在预扣上的上限快照。remaining 与 warn80 用这份快照，不再读配置。
   */
  settleQuota(userId: string, key: string, date: string, limit: number): Promise<QuotaSettle>;
  /** 释放预留：reserved−1，used 不变。 */
  releaseQuota(userId: string, key: string, date: string): Promise<void>;
  /**
   * 本卡失败步重试账本。没有行返回 null。
   * 先读本卡 status=reserved 的 jobprep_daily（流水线用过的 idem_key 都算），没有再读 retry-ledger。不调 RPC。
   */
  getJobprepRetryReservation(
    userId: string,
    jobCardId: string,
  ): Promise<JobprepRetryReservation | null>;
  /**
   * 已有本卡预留则更新那一行，不新插 reserved。没有行才 upsert retry-ledger。
   * 不调用 quota_reserve / quota_finish，避免再改 quota_usage。
   */
  saveJobprepRetryReservation(row: JobprepRetryReservation): Promise<void>;

  getUploadTexts(userId: string, ids: string[]): Promise<UploadTextRow[]>;
  insertOrganizeTask(row: {
    user_id: string;
    type: OrganizeTaskType;
    input_ref: Record<string, unknown>;
    output: OrganizeOutput;
    model: string | null;
    /** 缺省 succeeded，finished_at 为现在。running 不写 finished_at。 */
    status?: TaskStatus;
    error?: string | null;
  }): Promise<OrganizeTaskRow>;
  /** 只改已有列。找不到返回 null。succeeded 会把 error 清掉。 */
  updateOrganizeTask(
    userId: string,
    id: string,
    patch: {
      type?: OrganizeTaskType;
      output?: OrganizeOutput;
      status?: TaskStatus;
      error?: string | null;
      model?: string | null;
    },
  ): Promise<OrganizeTaskRow | null>;
  getOrganizeTask(userId: string, id: string): Promise<OrganizeTaskRow | null>;
  /**
   * 本人尚未确认的整理任务。status=succeeded，confirmed 不为 true，
   * type 为 organize / split / reading_to_entry。按 created_at 倒序。不含他人的行。
   */
  listUnconfirmedOrganizeTasks(userId: string): Promise<OrganizeTaskRow[]>;
  /**
   * 本人最近一条未放弃的 running / failed 整理。confirmed 为 true 的跳过。没有则 null。
   */
  latestOpenOrganizeTask(userId: string): Promise<OrganizeTaskRow | null>;
  /** 尚未确认则标记并返回 true；已确认或不存在返回 false。 */
  markOrganizeConfirmed(userId: string, id: string): Promise<boolean>;

  insertConversation(
    row: Omit<ConversationRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>,
  ): Promise<ConversationRow>;
  listConversations(userId: string, q: ConversationQuery): Promise<ConversationRow[]>;
  getConversation(userId: string, id: string): Promise<ConversationRow | null>;
  updateConversation(
    userId: string,
    id: string,
    patch: Partial<Pick<ConversationRow, 'title' | 'use_kb' | 'space_scope'>>,
  ): Promise<ConversationRow | null>;
  softDeleteConversation(userId: string, id: string): Promise<boolean>;

  insertMessage(row: MessageInsert): Promise<MessageRow>;
  listMessages(userId: string, conversationId: string): Promise<MessageRow[]>;
  getMessage(userId: string, id: string): Promise<MessageRow | null>;
  setMessageFeedback(userId: string, id: string, feedback: 'up' | 'down' | null): Promise<boolean>;
  /** 同一事务：意图则失败且不占额度；否则占 qa_daily 并插入。重复 client_key 返回原消息。 */
  beginUserMessage(input: ChatBeginInput): Promise<ChatBeginResult>;
  /** 同一事务：取消 queued/running 并释放一次；无消息则记意图；无任务则记意图。 */
  chatStop(userId: string, clientKey: string): Promise<ChatStopResult>;
  /** held 才结算或释放。第二次 applied=false。 */
  finishMessageQuota(
    userId: string,
    messageId: string,
    limit: number,
    commit: boolean,
  ): Promise<ChatFinishResult>;
  /** 入队前再查意图。命中则不建任务、不再占额度。幂等键仍是消息 id。 */
  enqueueChatJob(
    idempotencyKey: string,
    kind: 'qa' | 'chat',
    payload: unknown,
  ): Promise<ChatEnqueueResult>;
}

/** 名称唯一冲突（对应唯一索引 *_name_uq）。 */
export class UniqueViolation extends Error {}
