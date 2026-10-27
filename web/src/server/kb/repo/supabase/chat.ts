import type {
  ConversationQuery,
  ConversationRow,
  MessageRow,
  OrganizeOutput,
  OrganizeTaskRow,
  OrganizeTaskType,
  QuotaSettle,
  UploadTextRow,
} from '../types';
import { resolveQaDailyLimit } from '@/server/testConfig/resolve';
import { SupabaseBase, check, must, q } from './base';

const TASK_TYPES = new Set<OrganizeTaskType>(['organize', 'split', 'reading_to_entry']);
const UPLOAD_COLS = 'id,user_id,purpose,parse_status,extracted_text,file_deleted_at';

type UsageCell = { used: number; reserved: number };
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
 * 会话 / 整理 / qa·organize 额度。额度写入走 service_role（quota_usage 对用户只读）。
 * qa_daily、organize_daily 不能调用 quota_reserve（该函数拒绝这两种 kind）。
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
    return check(
      await this.svc
        .from('quota_usage')
        .select('used,reserved')
        .eq('user_id', u)
        .eq('date', date)
        .eq('key', key)
        .maybeSingle(),
    ) as UsageCell | null;
  }

  async reserveQuota(u: string, key: string, date: string): Promise<boolean> {
    const limit = await this.limitOf(u, key);
    const cur = await this.usageRow(u, key, date);
    const used = cur?.used ?? 0;
    const reserved = cur?.reserved ?? 0;
    if (used + reserved >= limit) return false;
    if (!cur) {
      check(
        await this.svc.from('quota_usage').insert({ user_id: u, date, key, used: 0, reserved: 1 }),
      );
    } else {
      check(
        await this.svc
          .from('quota_usage')
          .update({ reserved: reserved + 1 })
          .eq('user_id', u)
          .eq('date', date)
          .eq('key', key),
      );
    }
    return true;
  }

  async settleQuota(u: string, key: string, date: string): Promise<QuotaSettle> {
    const cur = await this.usageRow(u, key, date);
    const used = (cur?.used ?? 0) + 1;
    const reserved = Math.max(0, (cur?.reserved ?? 0) - 1);
    if (!cur) {
      check(
        await this.svc.from('quota_usage').insert({ user_id: u, date, key, used, reserved: 0 }),
      );
    } else {
      check(
        await this.svc
          .from('quota_usage')
          .update({ used, reserved })
          .eq('user_id', u)
          .eq('date', date)
          .eq('key', key),
      );
    }
    const limit = await this.limitOf(u, key);
    const threshold = Math.max(1, Math.floor((limit * 8) / 10));
    let warn80 = false;
    if (limit > 0 && used >= threshold) {
      const ins = await this.svc
        .from('quota_warn_log')
        .insert({ user_id: u, kind: key, quota_date: date });
      if (!ins.error) warn80 = true;
      else if (ins.error.code !== '23505')
        throw new Error(`db error ${ins.error.code ?? 'unknown'}`);
    }
    return { remaining: Math.max(0, limit - used - reserved), warn80 };
  }

  async releaseQuota(u: string, key: string, date: string): Promise<void> {
    const cur = await this.usageRow(u, key, date);
    if (!cur) return;
    check(
      await this.svc
        .from('quota_usage')
        .update({ reserved: Math.max(0, cur.reserved - 1) })
        .eq('user_id', u)
        .eq('date', date)
        .eq('key', key),
    );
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
  }): Promise<OrganizeTaskRow> {
    const now = new Date(this.now()).toISOString();
    const saved = must(
      await this.db
        .from('ai_task')
        .insert({
          user_id: row.user_id,
          type: row.type,
          input_ref: row.input_ref,
          output: row.output,
          status: 'succeeded',
          error: null,
          model: row.model,
          tokens_in: 0,
          tokens_out: 0,
          finished_at: now,
        })
        .select('*')
        .single(),
    ) as TaskDb;
    return asTask(saved)!;
  }

  async getOrganizeTask(u: string, id: string): Promise<OrganizeTaskRow | null> {
    const row = check(
      await this.db.from('ai_task').select('*').eq('user_id', u).eq('id', id).maybeSingle(),
    ) as TaskDb | null;
    return row ? asTask(row) : null;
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

  async insertMessage(row: Omit<MessageRow, 'id' | 'created_at'>): Promise<MessageRow> {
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
}
