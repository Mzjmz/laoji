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
  /**
   * 当前 status 属于 from 才写入。staleBefore 有值时，queued 还要 created_at 更早，
   * generating 还要 started_at 更早。改到 1 行返回 true，否则 false，不覆盖。
   */
  transition(
    userId: string,
    id: string,
    from: ExportStatus[],
    patch: JobPatch,
    staleBefore?: string,
  ): Promise<boolean>;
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

/**
 * 与 holdQuota.settle 同口径。
 * warn80 只在这次成功结算首次把 used 带到 max(1, floor(limit×0.8)) 时为 true。
 * 预留、释放、同日之后的结算都是 false。remaining = limit − (used + reserved)，且 ≥ 0。
 */
export interface ExportQuotaSettle {
  remaining: number;
  warn80: boolean;
}

/** 对齐 quota_reserve / quota_settle / quota_release。reserve 返回 null 表示超额。 */
export interface ExportQuota {
  reserve(userId: string, taskId: string): Promise<QuotaReservation | null>;
  settle(userId: string, reservation: QuotaReservation): Promise<ExportQuotaSettle>;
  release(userId: string, reservation: QuotaReservation): Promise<void>;
}

export interface ExportPorts {
  jobs: JobStore;
  storage: ObjectStorage;
  quota: ExportQuota;
}

/**
 * OpenAPI ExportJob。
 * quota_remaining / warn80 只在这次成功结算之后带上，供前端提示一次 quota.warn80。
 * 不改 openapi：ExportJob 没有 additionalProperties: false，多这两个字段仍合法。
 */
export interface ExportJobView {
  id: string;
  scope: ExportScope;
  status: ExportStatus;
  download_url: string | null;
  expires_at: string | null;
  quota_remaining?: number;
  warn80?: boolean;
}
