import 'server-only';

/** 与 OpenAPI ExportJob.status、既有 job_status 枚举一致。 */
export type ExportStatus = 'queued' | 'generating' | 'succeeded' | 'failed';
export type ExportScope = 'all' | 'space';

export interface ExportJob {
  id: string;
  user_id: string;
  scope: ExportScope;
  space_id: string | null;
  status: ExportStatus;
  storage_path: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface NewExportJob {
  id: string;
  user_id: string;
  scope: ExportScope;
  space_id: string | null;
  created_at: string;
}

export interface JobPatch {
  status?: ExportStatus;
  storage_path?: string | null;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  expires_at?: string | null;
}

export interface JobStore {
  insert(row: NewExportJob): Promise<ExportJob>;
  update(userId: string, id: string, patch: JobPatch): Promise<void>;
  get(userId: string, id: string): Promise<ExportJob | null>;
}

export interface ObjectStorage {
  upload(path: string, body: Buffer): Promise<void>;
  /** expiresSec 为签名 URL 有效秒数。 */
  signedUrl(path: string, expiresSec: number): Promise<string>;
}

export interface QuotaReservation {
  id: string;
  lease: string;
}

/** 对齐 quota_reserve / quota_settle / quota_release。reserve 返回 null 表示超额。 */
export interface ExportQuota {
  reserve(userId: string, taskId: string): Promise<QuotaReservation | null>;
  settle(userId: string, reservation: QuotaReservation): Promise<void>;
  release(userId: string, reservation: QuotaReservation): Promise<void>;
}

export interface ExportPorts {
  jobs: JobStore;
  storage: ObjectStorage;
  quota: ExportQuota;
}

/** OpenAPI ExportJob。 */
export interface ExportJobView {
  id: string;
  scope: ExportScope;
  status: ExportStatus;
  download_url: string | null;
  expires_at: string | null;
}
