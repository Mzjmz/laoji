import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import { trackServerEvent, type EventSink } from '@/server/kb/services/events';
import type { EventRow } from '@/server/kb/repo/types';
import type {
  ExportJob,
  ExportPorts,
  ExportQuota,
  ExportQuotaSettle,
  ExportScope,
  ExportStatus,
  JobPatch,
  JobStore,
  NewExportJob,
  ObjectStorage,
  QuotaReservation,
} from './ports';

const BUCKET = 'exports';
const JOB_COLS =
  'id,user_id,scope,space_id,status,storage_path,file_key,error,started_at,finished_at,expires_at,created_at';

const STATUSES: readonly ExportStatus[] = ['queued', 'generating', 'succeeded', 'failed'];

function asStatus(v: unknown): ExportStatus {
  if (typeof v === 'string' && (STATUSES as readonly string[]).includes(v))
    return v as ExportStatus;
  throw new Error('export job status');
}
function asScope(v: unknown): ExportScope {
  if (v === 'all' || v === 'space') return v;
  throw new Error('export job scope');
}
function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}
function jobPatch(patch: JobPatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.storage_path !== undefined) {
    row.storage_path = patch.storage_path;
    row.file_key = patch.storage_path;
  }
  if (patch.error !== undefined) row.error = patch.error;
  if (patch.started_at !== undefined) row.started_at = patch.started_at;
  if (patch.finished_at !== undefined) row.finished_at = patch.finished_at;
  if (patch.expires_at !== undefined) row.expires_at = patch.expires_at;
  return row;
}
function mapJob(row: Record<string, unknown>): ExportJob {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    scope: asScope(row.scope),
    space_id: str(row.space_id),
    status: asStatus(row.status),
    storage_path: str(row.storage_path) ?? str(row.file_key),
    error: str(row.error),
    started_at: str(row.started_at),
    finished_at: str(row.finished_at),
    expires_at: str(row.expires_at),
    created_at: String(row.created_at),
  };
}
function firstRow(data: unknown): Record<string, unknown> | null {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object') return null;
  return raw as Record<string, unknown>;
}
function rpcOk(data: unknown): boolean {
  if (typeof data === 'boolean') return data;
  if (Array.isArray(data)) return rpcOk(data[0]);
  if (data && typeof data === 'object') return Object.values(data).some((v) => v === true);
  return false;
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
function dayOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const day = v.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}
function eventSink(svc: SupabaseClient): EventSink {
  return {
    async insertEvents(rows: EventRow[]) {
      const { error } = await svc.from('event').insert(rows);
      if (error) throw new Error('event insert failed');
    },
  };
}

class SupabaseJobs implements JobStore {
  constructor(private readonly svc: SupabaseClient) {}

  async insert(row: NewExportJob): Promise<ExportJob> {
    const { data, error } = await this.svc
      .from('export_job')
      .insert({
        id: row.id,
        user_id: row.user_id,
        scope: row.scope,
        space_id: row.space_id,
        status: 'queued',
        created_at: row.created_at,
      })
      .select(JOB_COLS)
      .single();
    if (error || !data) throw new Error('export insert failed');
    return mapJob(data as Record<string, unknown>);
  }

  async update(userId: string, id: string, patch: JobPatch): Promise<void> {
    const { error } = await this.svc
      .from('export_job')
      .update(jobPatch(patch))
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw new Error('export update failed');
  }

  async transition(
    userId: string,
    id: string,
    from: ExportStatus[],
    patch: JobPatch,
    staleBefore?: string,
  ): Promise<boolean> {
    let query = this.svc
      .from('export_job')
      .update(jobPatch(patch))
      .eq('id', id)
      .eq('user_id', userId)
      .in('status', from);
    if (staleBefore !== undefined) {
      const cut = `"${staleBefore.replaceAll('"', '""')}"`;
      query = query.or(
        `and(status.eq.queued,created_at.lt.${cut}),and(status.eq.generating,started_at.lt.${cut})`,
      );
    }
    const { data, error } = await query.select('id');
    if (error) throw new Error('export update failed');
    return Array.isArray(data) && data.length === 1;
  }

  async get(userId: string, id: string): Promise<ExportJob | null> {
    const { data, error } = await this.svc
      .from('export_job')
      .select(JOB_COLS)
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error('export read failed');
    if (!data) return null;
    return mapJob(data as Record<string, unknown>);
  }
}

class SupabaseStorage implements ObjectStorage {
  constructor(private readonly svc: SupabaseClient) {}

  async upload(path: string, body: Buffer): Promise<void> {
    const { error } = await this.svc.storage.from(BUCKET).upload(path, body, {
      contentType: 'application/zip',
      upsert: true,
    });
    if (error) throw new Error('export upload failed');
  }

  async signedUrl(path: string, expiresSec: number): Promise<string> {
    const { data, error } = await this.svc.storage.from(BUCKET).createSignedUrl(path, expiresSec);
    if (error || !data?.signedUrl) throw new Error('export sign failed');
    return data.signedUrl;
  }
}

class SupabaseQuota implements ExportQuota {
  constructor(private readonly svc: SupabaseClient) {}

  async reserve(userId: string, taskId: string): Promise<QuotaReservation | null> {
    const { data, error } = await this.svc.rpc('quota_reserve', {
      p_user: userId,
      p_kind: 'export_daily',
      p_job_card: null,
      p_task: taskId,
    });
    if (error) throw new Error('quota_reserve failed');
    const id = str(firstRow(data)?.id);
    if (!id) return null;
    const got = await this.svc
      .from('quota_reservation')
      .select('lease_token')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    const lease = str((got.data as { lease_token?: unknown } | null)?.lease_token);
    if (got.error || !lease) throw new Error('quota lease missing');
    return { id, lease };
  }

  /** 结算前看 quota_warn_log 有没有这一行。0015 的插入是 on conflict do nothing，不返回是否写入。 */
  private async warnLogged(userId: string, day: string): Promise<boolean> {
    const log = await this.svc
      .from('quota_warn_log')
      .select('kind')
      .eq('user_id', userId)
      .eq('kind', 'export_daily')
      .eq('quota_date', day)
      .maybeSingle();
    if (log.error) throw new Error('quota_settle failed');
    return !!log.data;
  }

  private async reservationDay(userId: string, id: string): Promise<string | null> {
    const prior = await this.svc
      .from('quota_reservation')
      .select('quota_date')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (prior.error) throw new Error('quota_settle failed');
    return dayOf((prior.data as { quota_date?: unknown } | null)?.quota_date);
  }

  private async usageOf(userId: string, day: string): Promise<{ used: number; reserved: number }> {
    const usage = await this.svc
      .from('quota_usage')
      .select('used,reserved')
      .eq('user_id', userId)
      .eq('date', day)
      .eq('key', 'export_daily')
      .maybeSingle();
    if (usage.error) throw new Error('quota_settle failed');
    const row = usage.data as { used?: unknown; reserved?: unknown } | null;
    return { used: num(row?.used), reserved: num(row?.reserved) };
  }

  /** 用户覆盖优先，否则全局默认。与 0015 quota_settle 读 quota_config 的顺序相同。 */
  private async limitOf(userId: string): Promise<number> {
    const over = await this.svc
      .from('quota_config')
      .select('default_value')
      .eq('key', 'export_daily')
      .eq('user_id', userId)
      .maybeSingle();
    if (over.error) throw new Error('quota_settle failed');
    if (over.data) return num((over.data as { default_value?: unknown }).default_value);
    const base = await this.svc
      .from('quota_config')
      .select('default_value')
      .eq('key', 'export_daily')
      .is('user_id', null)
      .maybeSingle();
    if (base.error) throw new Error('quota_settle failed');
    return num((base.data as { default_value?: unknown } | null)?.default_value);
  }

  /**
   * quota_settle 成功后，按结算前后 quota_warn_log 是否新出现这一行返回 warn80。
   * 同一笔再结算仍抛错（RPC 返回 false）。warn80 为真时写一条 quota_warn，props 只有 key、used、limit。
   * 埋点失败不改变返回值。
   */
  async settle(userId: string, reservation: QuotaReservation): Promise<ExportQuotaSettle> {
    const day = await this.reservationDay(userId, reservation.id);
    const loggedBefore = day ? await this.warnLogged(userId, day) : false;
    const { data, error } = await this.svc.rpc('quota_settle', {
      p_id: reservation.id,
      p_token: reservation.lease,
    });
    if (error || !rpcOk(data)) throw new Error('quota_settle failed');
    if (!day) return { remaining: 0, warn80: false };
    const usage = await this.usageOf(userId, day);
    const limit = await this.limitOf(userId);
    const warn80 = !loggedBefore && (await this.warnLogged(userId, day));
    if (warn80) {
      try {
        await trackServerEvent(eventSink(this.svc), userId, 'quota_warn', {
          key: 'export_daily',
          used: usage.used,
          limit,
        });
      } catch {
        // 埋点失败不改变结算结果。
      }
    }
    return { remaining: Math.max(0, limit - usage.used - usage.reserved), warn80 };
  }

  async release(_userId: string, reservation: QuotaReservation): Promise<void> {
    const { data, error } = await this.svc.rpc('quota_release', {
      p_id: reservation.id,
      p_token: reservation.lease,
      p_reason: 'failed',
    });
    if (error || !rpcOk(data)) throw new Error('quota_release failed');
  }
}

/** service_role。调用方必须自己带 user_id，本模块的读写都带。 */
export function supabaseExportPorts(svc: SupabaseClient = getServiceClient()): ExportPorts {
  return {
    jobs: new SupabaseJobs(svc),
    storage: new SupabaseStorage(svc),
    quota: new SupabaseQuota(svc),
  };
}
