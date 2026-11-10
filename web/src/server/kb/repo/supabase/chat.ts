import type {
  ChatBeginInput,
  ChatBeginResult,
  ChatEnqueueResult,
  ChatFinishResult,
  ChatStopResult,
  ConversationQuery,
  ConversationRow,
  JobprepRetryReservation,
  MessageInsert,
  MessageRow,
  OrganizeOutput,
  OrganizeTaskRow,
  OrganizeTaskType,
  QaHold,
  QuotaSettle,
  ReservationReleaseReason,
  UploadTextRow,
} from '../types';
import { shouldLogWarn80 } from '@/lib/quota-warn';
import { resolveQaDailyLimit } from '@/server/testConfig/resolve';
import { SupabaseBase, check, must, q, type R } from './base';

const TASK_TYPES = new Set<OrganizeTaskType>(['organize', 'split', 'reading_to_entry']);
const UPLOAD_COLS = 'id,user_id,purpose,parse_status,extracted_text,file_deleted_at';

type UsageCell = { used: number; reserved: number };

const QUOTA_ATTEMPTS = 32;

function asInt(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  throw new Error('quota number');
}

/** 与真实 quota_reserve 的 task_id 错开，避免幂等命中别人的预留。 */
const RETRY_LEDGER_TASK = 'retry-ledger';
const retryLedgerIdem = (jobCardId: string) => `jobprep_daily:${jobCardId}:${RETRY_LEDGER_TASK}`;
const RETRY_STATUSES = new Set(['reserved', 'settled', 'released']);
const RETRY_PHASES = new Set(['running', 'awaiting_retry']);
const RETRY_REASONS = new Set<ReservationReleaseReason>([
  'step1_failed',
  'expired',
  'card_deleted',
  'retry_exhausted',
  'retry_expired',
  'user_regenerate',
  'failed',
]);

type RetryDb = {
  id: string;
  user_id: string;
  job_card_id: string | null;
  quota_date: string;
  status: string;
  phase: string;
  lease_token: string;
  expires_at: string;
  step2_failed_at: string | null;
  release_reason: string | null;
};

function mapRetry(raw: RetryDb): JobprepRetryReservation {
  if (!raw.job_card_id || !RETRY_STATUSES.has(raw.status) || !RETRY_PHASES.has(raw.phase)) {
    throw new Error('retry reservation row');
  }
  const reason = raw.release_reason;
  if (reason != null && !RETRY_REASONS.has(reason as ReservationReleaseReason)) {
    throw new Error('retry reservation row');
  }
  const expiresAt = new Date(raw.expires_at).toISOString();
  if (Number.isNaN(Date.parse(expiresAt))) throw new Error('retry reservation row');
  return {
    id: raw.id,
    userId: raw.user_id,
    jobCardId: raw.job_card_id,
    quotaDate: String(raw.quota_date).slice(0, 10),
    status: raw.status as JobprepRetryReservation['status'],
    phase: raw.phase as JobprepRetryReservation['phase'],
    leaseToken: raw.lease_token,
    expiresAt,
    step2FailedAt: raw.step2_failed_at,
    releaseReason: reason as ReservationReleaseReason | null,
  };
}
type TaskDb = {
  id: string;
  user_id: string;
  type: string;
  input_ref: Record<string, unknown> | null;
  output: OrganizeOutput | null;
  status: OrganizeTaskRow['status'];
  error: string | null;
  model: string | null;
  created_at: string;
  finished_at: string | null;
};

function asTask(row: TaskDb): OrganizeTaskRow | null {
  if (!TASK_TYPES.has(row.type as OrganizeTaskType)) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    type: row.type as OrganizeTaskType,
    input_ref: row.input_ref ?? {},
    output: row.output ?? { original_text: '', items: [], duplicates: [] },
    status: row.status,
    error: row.error,
    model: row.model,
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/**
 * 会话 / 整理 / qa·organize·ppt 额度。额度写入走 service_role（quota_usage 对用户只读）。
 * qa_daily、organize_daily、ppt_daily 不能调用 quota_reserve（该函数拒绝这三种 kind）。
 * 读到的 used 与 reserved 对不上就重读，避免并发把绝对写入盖掉。
 * 释放的比较更新重试耗尽时只记日志并返回，不抛，避免盖住调用方原来的错误。
 */
export abstract class SupabaseChatRepo extends SupabaseBase {
  private async limitOf(u: string, key: string): Promise<number> {
    const rows = (check(
      await this.svc
        .from('quota_config')
        .select('default_value,user_id')
        .eq('key', key)
        .or(`user_id.is.null,user_id.eq.${u}`),
    ) ?? []) as { default_value: number; user_id: string | null }[];
    const over = rows.find((r) => r.user_id);
    const base = rows.find((r) => !r.user_id);
    const raw = (over ?? base)?.default_value ?? 0;
    if (key !== 'qa_daily') return raw;
    return resolveQaDailyLimit(u, raw, { now: this.now });
  }

  private async usageRow(u: string, key: string, date: string): Promise<UsageCell | null> {
    const row = check(
      await this.svc
        .from('quota_usage')
        .select('used,reserved')
        .eq('user_id', u)
        .eq('date', date)
        .eq('key', key)
        .maybeSingle(),
    ) as { used: unknown; reserved: unknown } | null;
    if (!row) return null;
    return { used: asInt(row.used), reserved: asInt(row.reserved) };
  }

  /** 插入冲突或比较更新落空返回 false，调用方重读。不把超额写成 false。 */
  private async writeUsage(
    u: string,
    key: string,
    date: string,
    prev: UsageCell | null,
    next: UsageCell,
  ): Promise<boolean> {
    if (!prev) {
      const inserted = await this.svc
        .from('quota_usage')
        .insert({ user_id: u, date, key, used: next.used, reserved: next.reserved })
        .select('user_id');
      if (!inserted.error) return true;
      if (inserted.error.code === '23505') return false;
      throw new Error(`db error ${inserted.error.code ?? 'unknown'}`);
    }
    const updated = await this.svc
      .from('quota_usage')
      .update({ used: next.used, reserved: next.reserved })
      .eq('user_id', u)
      .eq('date', date)
      .eq('key', key)
      .eq('used', prev.used)
      .eq('reserved', prev.reserved)
      .select('used');
    if (updated.error) throw new Error(`db error ${updated.error.code ?? 'unknown'}`);
    return Array.isArray(updated.data) && updated.data.length > 0;
  }

  async reserveQuota(u: string, key: string, date: string): Promise<boolean> {
    const limit = await this.limitOf(u, key);
    for (let attempt = 0; attempt < QUOTA_ATTEMPTS; attempt += 1) {
      const cur = await this.usageRow(u, key, date);
      const used = cur?.used ?? 0;
      const reserved = cur?.reserved ?? 0;
      if (used + reserved >= limit) return false;
      if (await this.writeUsage(u, key, date, cur, { used, reserved: reserved + 1 })) return true;
    }
    const last = await this.usageRow(u, key, date);
    if ((last?.used ?? 0) + (last?.reserved ?? 0) >= limit) return false;
    throw new Error('db error quota_contention');
  }

  async settleQuota(u: string, key: string, date: string, limit: number): Promise<QuotaSettle> {
    for (let attempt = 0; attempt < QUOTA_ATTEMPTS; attempt += 1) {
      const cur = await this.usageRow(u, key, date);
      const used = (cur?.used ?? 0) + 1;
      const reserved = Math.max(0, (cur?.reserved ?? 0) - 1);
      if (!(await this.writeUsage(u, key, date, cur, { used, reserved }))) continue;
      let warn80 = false;
      if (shouldLogWarn80(used, limit, false)) {
        const ins = await this.svc
          .from('quota_warn_log')
          .insert({ user_id: u, kind: key, quota_date: date });
        if (!ins.error) warn80 = true;
        else if (ins.error.code !== '23505')
          throw new Error(`db error ${ins.error.code ?? 'unknown'}`);
      }
      return { remaining: Math.max(0, limit - used - reserved), warn80 };
    }
    throw new Error('db error quota_contention');
  }

  async releaseQuota(u: string, key: string, date: string): Promise<void> {
    for (let attempt = 0; attempt < QUOTA_ATTEMPTS; attempt += 1) {
      const cur = await this.usageRow(u, key, date);
      if (!cur || cur.reserved <= 0) return;
      if (
        await this.writeUsage(u, key, date, cur, { used: cur.used, reserved: cur.reserved - 1 })
      ) {
        return;
      }
    }
    const last = await this.usageRow(u, key, date);
    if (!last || last.reserved <= 0) return;
    // quota_usage 没有单独的预留 uuid。reservation_id 用主键 user_id:date:key。scene 是额度键。
    console.error(
      JSON.stringify({
        code: 'QUOTA_RELEASE_EXHAUSTED',
        reservation_id: `${u}:${date}:${key}`,
        scene: key,
      }),
    );
  }

  async getJobprepRetryReservation(
    userId: string,
    jobCardId: string,
  ): Promise<JobprepRetryReservation | null> {
    const active = await this.readRetryRow(userId, jobCardId, { reserved: true });
    if (active) return active;
    return this.readRetryRow(userId, jobCardId, { reserved: false });
  }

  /**
   * 同卡 kind 在 status=reserved 时只能有一行（quota_reservation_active_uq）。
   * 流水线留下的那一行 idem 不是 retry-ledger。重试必须更新它，不能再插一行。
   */
  async saveJobprepRetryReservation(row: JobprepRetryReservation): Promise<void> {
    const patch = {
      lease_token: row.leaseToken,
      quota_date: row.quotaDate,
      status: row.status,
      phase: row.phase,
      expires_at: row.expiresAt,
      step2_failed_at: row.step2FailedAt,
      release_reason: row.releaseReason,
      ...(row.status === 'settled' ? { settled_at: new Date(this.now()).toISOString() } : {}),
      ...(row.status === 'released' ? { released_at: new Date(this.now()).toISOString() } : {}),
    };
    const owned = check(
      await this.svc
        .from('quota_reservation')
        .select('id')
        .eq('id', row.id)
        .eq('user_id', row.userId)
        .maybeSingle(),
    ) as { id: string } | null;
    if (owned) {
      await this.writeRetryRow(owned.id, row.userId, patch);
      return;
    }
    const active = check(
      await this.svc
        .from('quota_reservation')
        .select('id')
        .eq('user_id', row.userId)
        .eq('job_card_id', row.jobCardId)
        .eq('kind', 'jobprep_daily')
        .eq('status', 'reserved')
        .maybeSingle(),
    ) as { id: string } | null;
    if (active) {
      await this.writeRetryRow(active.id, row.userId, patch);
      return;
    }
    check(
      await this.svc.from('quota_reservation').upsert(
        {
          id: row.id,
          user_id: row.userId,
          job_card_id: row.jobCardId,
          kind: 'jobprep_daily',
          task_id: RETRY_LEDGER_TASK,
          idem_key: retryLedgerIdem(row.jobCardId),
          ...patch,
        },
        { onConflict: 'idem_key' },
      ),
    );
  }

  private async readRetryRow(
    userId: string,
    jobCardId: string,
    which: { reserved: boolean },
  ): Promise<JobprepRetryReservation | null> {
    let query = this.svc
      .from('quota_reservation')
      .select(
        'id,user_id,job_card_id,quota_date,status,phase,lease_token,expires_at,step2_failed_at,release_reason',
      )
      .eq('user_id', userId)
      .eq('job_card_id', jobCardId)
      .eq('kind', 'jobprep_daily');
    query = which.reserved
      ? query.eq('status', 'reserved')
      : query.eq('idem_key', retryLedgerIdem(jobCardId));
    const raw = check(await query.maybeSingle()) as RetryDb | null;
    return raw ? mapRetry(raw) : null;
  }

  private async writeRetryRow(
    id: string,
    userId: string,
    patch: Record<string, string | null>,
  ): Promise<void> {
    const updated = await this.svc
      .from('quota_reservation')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');
    check(updated);
    if (!Array.isArray(updated.data) || updated.data.length !== 1)
      throw new Error('db error no_data');
  }

  async getUploadTexts(u: string, ids: string[]): Promise<UploadTextRow[]> {
    if (!ids.length) return [];
    return (check(
      await this.db.from('upload_file').select(UPLOAD_COLS).eq('user_id', u).in('id', ids),
    ) ?? []) as UploadTextRow[];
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
    const now = new Date(this.now()).toISOString();
    const status = row.status ?? 'succeeded';
    const saved = must(
      await this.db
        .from('ai_task')
        .insert({
          user_id: row.user_id,
          type: row.type,
          input_ref: row.input_ref,
          output: row.output,
          status,
          error: status === 'succeeded' ? null : (row.error ?? null),
          model: row.model,
          tokens_in: 0,
          tokens_out: 0,
          finished_at: status === 'running' ? null : now,
        })
        .select('*')
        .single(),
    ) as TaskDb;
    return asTask(saved)!;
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
    const current = await this.getOrganizeTask(u, id);
    if (!current) return null;
    const status = patch.status ?? current.status;
    const error = status === 'succeeded' ? null : patch.error !== undefined ? patch.error : current.error;
    const finishedAt =
      patch.status === 'running'
        ? null
        : patch.status === 'succeeded' || patch.status === 'failed'
          ? new Date(this.now()).toISOString()
          : current.finished_at;
    const saved = must(
      await this.db
        .from('ai_task')
        .update({
          ...(patch.type ? { type: patch.type } : {}),
          ...(patch.output ? { output: patch.output } : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          status,
          error,
          finished_at: finishedAt,
        })
        .eq('user_id', u)
        .eq('id', id)
        .select('*')
        .single(),
    ) as TaskDb;
    return asTask(saved);
  }

  async getOrganizeTask(u: string, id: string): Promise<OrganizeTaskRow | null> {
    const row = check(
      await this.db.from('ai_task').select('*').eq('user_id', u).eq('id', id).maybeSingle(),
    ) as TaskDb | null;
    return row ? asTask(row) : null;
  }

  async listUnconfirmedOrganizeTasks(u: string): Promise<OrganizeTaskRow[]> {
    const rows = (check(
      await this.db
        .from('ai_task')
        .select('*')
        .eq('user_id', u)
        .eq('status', 'succeeded')
        .in('type', ['organize', 'split', 'reading_to_entry'])
        .order('created_at', { ascending: false }),
    ) ?? []) as TaskDb[];
    const out: OrganizeTaskRow[] = [];
    for (const row of rows) {
      const task = asTask(row);
      if (task && task.output.confirmed !== true) out.push(task);
    }
    return out;
  }

  async latestOpenOrganizeTask(u: string): Promise<OrganizeTaskRow | null> {
    const rows = (check(
      await this.db
        .from('ai_task')
        .select('*')
        .eq('user_id', u)
        .in('status', ['running', 'failed'])
        .in('type', ['organize', 'split', 'reading_to_entry'])
        .order('created_at', { ascending: false })
        .limit(40),
    ) ?? []) as TaskDb[];
    for (const row of rows) {
      const task = asTask(row);
      if (task && task.output.confirmed !== true) return task;
    }
    return null;
  }

  async markOrganizeConfirmed(u: string, id: string): Promise<boolean> {
    const t = await this.getOrganizeTask(u, id);
    if (!t || t.output.confirmed) return false;
    check(
      await this.db
        .from('ai_task')
        .update({ output: { ...t.output, confirmed: true } })
        .eq('user_id', u)
        .eq('id', id),
    );
    return true;
  }

  async insertConversation(
    row: Omit<ConversationRow, 'id' | 'created_at' | 'updated_at' | 'deleted_at'>,
  ): Promise<ConversationRow> {
    return must(
      await this.db.from('conversation').insert(row).select('*').single(),
    ) as ConversationRow;
  }

  async listConversations(u: string, query: ConversationQuery): Promise<ConversationRow[]> {
    let b = this.db
      .from('conversation')
      .select('*')
      .eq('user_id', u)
      .eq('type', query.type)
      .is('deleted_at', null);
    if (query.after) {
      const k = q(query.after.key);
      const id = q(query.after.id);
      b = b.or(`updated_at.lt.${k},and(updated_at.eq.${k},id.lt.${id})`);
    }
    if (query.text) {
      const needle = query.text.replace(/[%_\\,().]/g, ' ');
      const p = q(`%${needle}%`);
      const msgHits = (check(
        await this.db
          .from('message')
          .select('conversation_id')
          .eq('user_id', u)
          .ilike('content', `%${needle}%`),
      ) ?? []) as { conversation_id: string }[];
      const ids = [...new Set(msgHits.map((m) => m.conversation_id))];
      const extra = ids.length ? `,id.in.(${ids.join(',')})` : '';
      b = b.or(`title.ilike.${p},book_title.ilike.${p},book_author.ilike.${p}${extra}`);
    }
    return (check(
      await b
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(query.limit),
    ) ?? []) as ConversationRow[];
  }

  async getConversation(u: string, id: string): Promise<ConversationRow | null> {
    return check(
      await this.db
        .from('conversation')
        .select('*')
        .eq('user_id', u)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle(),
    ) as ConversationRow | null;
  }

  async updateConversation(
    u: string,
    id: string,
    patch: Partial<Pick<ConversationRow, 'title' | 'use_kb' | 'space_scope'>>,
  ): Promise<ConversationRow | null> {
    const cur = await this.getConversation(u, id);
    if (!cur) return null;
    return must(
      await this.db
        .from('conversation')
        .update({ ...patch, updated_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('id', id)
        .select('*')
        .single(),
    ) as ConversationRow;
  }

  async softDeleteConversation(u: string, id: string): Promise<boolean> {
    const cur = await this.getConversation(u, id);
    if (!cur) return false;
    check(
      await this.db
        .from('conversation')
        .update({ deleted_at: new Date(this.now()).toISOString() })
        .eq('user_id', u)
        .eq('id', id),
    );
    return true;
  }

  async insertMessage(row: MessageInsert): Promise<MessageRow> {
    // message RLS 只核 user_id。插入前用本人客户端核对会话 id 与 user_id，对不上按 42501 拒绝。
    const owned = check(
      await this.db
        .from('conversation')
        .select('id')
        .eq('id', row.conversation_id)
        .eq('user_id', row.user_id)
        .maybeSingle(),
    );
    if (!owned) throw new Error('db error 42501');
    const saved = must(
      await this.db.from('message').insert(row).select('*').single(),
    ) as MessageRow;
    check(
      await this.db
        .from('conversation')
        .update({ updated_at: new Date(this.now()).toISOString() })
        .eq('user_id', row.user_id)
        .eq('id', row.conversation_id),
    );
    return saved;
  }

  async listMessages(u: string, conversationId: string): Promise<MessageRow[]> {
    return (check(
      await this.db
        .from('message')
        .select('*')
        .eq('user_id', u)
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }),
    ) ?? []) as MessageRow[];
  }

  async getMessage(u: string, id: string): Promise<MessageRow | null> {
    return check(
      await this.db.from('message').select('*').eq('user_id', u).eq('id', id).maybeSingle(),
    ) as MessageRow | null;
  }

  async setMessageFeedback(
    u: string,
    id: string,
    feedback: 'up' | 'down' | null,
  ): Promise<boolean> {
    const cur = await this.getMessage(u, id);
    if (!cur) return false;
    check(await this.db.from('message').update({ feedback }).eq('user_id', u).eq('id', id));
    return true;
  }

  async beginUserMessage(input: ChatBeginInput): Promise<ChatBeginResult> {
    const raw = await this.rpc<Record<string, unknown>>('chat_begin_user_message', {
      p_user: input.user_id,
      p_conversation: input.conversation_id,
      p_content: input.content,
      p_client_key: input.client_key,
      p_title: input.title,
      p_limit: input.quota_limit,
      p_date: input.quota_date,
    });
    return {
      created: raw.created === true,
      stopped: raw.stopped === true,
      quota_exceeded: raw.quota_exceeded === true,
      used: typeof raw.used === 'number' ? raw.used : 0,
      message: asChatMessage(raw.message),
    };
  }

  async chatStop(userId: string, clientKey: string): Promise<ChatStopResult> {
    const raw = await this.rpc<{ status?: string; message_id?: string | null }>('chat_stop', {
      p_user: userId,
      p_client_key: clientKey,
    });
    return { status: raw.status ?? 'cancelled', message_id: raw.message_id ?? null };
  }

  async finishMessageQuota(
    userId: string,
    messageId: string,
    limit: number,
    commit: boolean,
  ): Promise<ChatFinishResult> {
    const raw = await this.rpc<{ applied?: boolean; remaining?: number; warn80?: boolean }>(
      'chat_qa_finish',
      { p_message: messageId, p_user: userId, p_commit: commit, p_limit: limit },
    );
    return {
      applied: raw.applied === true,
      remaining: typeof raw.remaining === 'number' ? raw.remaining : 0,
      warn80: raw.warn80 === true,
    };
  }

  async enqueueChatJob(
    idempotencyKey: string,
    kind: 'qa' | 'chat',
    payload: unknown,
  ): Promise<ChatEnqueueResult> {
    const raw = await this.rpc<{
      created?: boolean;
      stopped?: boolean;
      fallback?: boolean;
      job?: { id?: string } | null;
    }>('chat_enqueue_job', {
      p_idempotency_key: idempotencyKey,
      p_kind: kind,
      p_payload: payload ?? null,
    });
    return {
      created: raw.created === true,
      stopped: raw.stopped === true,
      fallback: raw.fallback === true,
      job_id: raw.job?.id ?? null,
    };
  }

  private async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const res = (await this.svc.rpc(fn, args)) as R<T>;
    if (res.error) {
      if (res.error.code === '42501') throw new Error('db error 42501');
      throw new Error(`db error ${res.error.code ?? 'unknown'}`);
    }
    if (res.data === null || res.data === undefined) throw new Error('db error no_data');
    return res.data;
  }
}

function asChatMessage(raw: unknown): MessageRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<MessageRow>;
  if (!m.id || !m.conversation_id || !m.user_id || !m.role || m.content === undefined) return null;
  const hold: QaHold =
    m.qa_hold === 'held' || m.qa_hold === 'released' || m.qa_hold === 'settled'
      ? m.qa_hold
      : 'none';
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    user_id: m.user_id,
    role: m.role,
    content: m.content,
    citations: Array.isArray(m.citations) ? m.citations : [],
    no_kb_hit: m.no_kb_hit ?? false,
    card_type: m.card_type ?? null,
    card_payload: m.card_payload ?? null,
    feedback: m.feedback ?? null,
    model: m.model ?? null,
    tokens_in: m.tokens_in ?? 0,
    tokens_out: m.tokens_out ?? 0,
    status: m.status === 'interrupted' || m.status === 'failed' ? m.status : 'ok',
    created_at: m.created_at ?? '',
    client_key: m.client_key ?? null,
    qa_hold: hold,
    qa_hold_date: m.qa_hold_date ?? null,
  };
}
