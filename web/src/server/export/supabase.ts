import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import type {
  ExportJob,
  ExportPorts,
  ExportQuota,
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
    const { error } = await this.svc
      .from('export_job')
      .update(row)
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw new Error('export update failed');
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

  async settle(_userId: string, reservation: QuotaReservation): Promise<void> {
    const { data, error } = await this.svc.rpc('quota_settle', {
      p_id: reservation.id,
      p_token: reservation.lease,
    });
    if (error || !rpcOk(data)) throw new Error('quota_settle failed');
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
