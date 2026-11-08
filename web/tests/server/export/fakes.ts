import { shouldLogWarn80 } from '@/lib/quota-warn';
import { shanghaiDate } from '@/server/kb/clock';
import type { QuotaUsageRow } from '@/server/kb/repo/types';
import { trackServerEvent, type EventSink } from '@/server/kb/services/events';
import type {
  ExportJob,
  ExportPorts,
  ExportQuotaSettle,
  ExportStatus,
  JobPatch,
  NewExportJob,
  QuotaReservation,
} from '@/server/export/ports';

function olderThan(anchor: string | null, cutoff: string): boolean {
  if (!anchor) return false;
  const at = Date.parse(anchor);
  const cut = Date.parse(cutoff);
  if (Number.isNaN(at) || Number.isNaN(cut)) return false;
  return at < cut;
}

/** 与 Supabase 的 or 条件相同：queued 看 created_at，generating 看 started_at。 */
function matchesStale(job: ExportJob, cutoff: string): boolean {
  if (job.status === 'queued') return olderThan(job.created_at, cutoff);
  if (job.status === 'generating') return olderThan(job.started_at, cutoff);
  return false;
}

/** 与 MemoryRepo 的 warns / usage 同一形状，settle 写入后 GET /quota 能读到 export_daily.warn80。 */
export interface ExportWarnSink extends EventSink {
  warns: Map<string, string[]>;
  usage: Map<string, QuotaUsageRow[]>;
  now(): Date;
}

export class MemoryJobs {
  rows = new Map<string, ExportJob>();

  async insert(row: NewExportJob): Promise<ExportJob> {
    const job: ExportJob = {
      ...row,
      status: 'queued',
      storage_path: null,
      error: null,
      started_at: null,
      finished_at: null,
      expires_at: null,
    };
    this.rows.set(job.id, job);
    return { ...job };
  }

  async update(userId: string, id: string, patch: JobPatch): Promise<void> {
    const job = this.rows.get(id);
    if (!job || job.user_id !== userId) throw new Error('job missing');
    Object.assign(job, patch);
  }

  async transition(
    userId: string,
    id: string,
    from: ExportStatus[],
    patch: JobPatch,
    staleBefore?: string,
  ): Promise<boolean> {
    const job = this.rows.get(id);
    if (!job || job.user_id !== userId) return false;
    if (!from.includes(job.status)) return false;
    if (staleBefore !== undefined && !matchesStale(job, staleBefore)) return false;
    Object.assign(job, patch);
    return true;
  }

  async get(userId: string, id: string): Promise<ExportJob | null> {
    const job = this.rows.get(id);
    if (!job || job.user_id !== userId) return null;
    return { ...job };
  }
}

export class MemoryStorage {
  objects = new Map<string, Buffer>();
  failUpload = false;

  async upload(path: string, body: Buffer): Promise<void> {
    if (this.failUpload) throw new Error('upload failed');
    this.objects.set(path, Buffer.from(body));
  }

  async signedUrl(path: string, expiresSec: number): Promise<string> {
    if (!this.objects.has(path)) throw new Error('object missing');
    return `https://storage.local/exports/${path}?e=${expiresSec}`;
  }
}

type QuotaRow = { userId: string; taskId: string; status: 'reserved' | 'settled' | 'released' };

/** 口径同 quota_reserve：当日 settled+reserved >= limit 则拒绝；释放后不再计入。 */
export class MemoryQuota {
  rows = new Map<string, QuotaRow>();
  /** 没接 kb repo 时，自己记当日是否已经写过 warn，保证 settle 的返回值仍去重。 */
  private readonly localWarns = new Set<string>();

  constructor(
    private readonly limitOf: (userId: string) => Promise<number>,
    private readonly sink?: ExportWarnSink,
  ) {}

  private used(userId: string): number {
    let n = 0;
    for (const row of this.rows.values()) {
      if (row.userId === userId && row.status !== 'released') n += 1;
    }
    return n;
  }

  private count(userId: string, status: QuotaRow['status']): number {
    let n = 0;
    for (const row of this.rows.values()) {
      if (row.userId === userId && row.status === status) n += 1;
    }
    return n;
  }

  async reserve(userId: string, taskId: string): Promise<QuotaReservation | null> {
    const existing = [...this.rows.entries()].find(([, row]) => row.taskId === taskId);
    if (existing) {
      const [id, row] = existing;
      if (row.status !== 'reserved') return null;
      return { id, lease: id };
    }
    if (this.used(userId) >= (await this.limitOf(userId))) return null;
    const id = crypto.randomUUID();
    this.rows.set(id, { userId, taskId, status: 'reserved' });
    return { id, lease: id };
  }

  /**
   * 成功结算才记 warn。口径与 MemoryRepo.settleQuota 相同：
   * used 达到线且当天 warns 还没有 export_daily 时写入，并记一条 quota_warn。
   * 预留和释放不进这里。同一笔再 settle 抛错，不另写。
   */
  async settle(userId: string, reservation: QuotaReservation): Promise<ExportQuotaSettle> {
    const row = this.rows.get(reservation.id);
    if (!row || row.userId !== userId || row.status !== 'reserved') throw new Error('settle');
    row.status = 'settled';
    const limit = await this.limitOf(userId);
    const used = this.count(userId, 'settled');
    const reserved = this.count(userId, 'reserved');
    const day = shanghaiDate(this.sink ? this.sink.now() : new Date());
    const wk = `${userId}:${day}`;
    const kinds = this.sink?.warns.get(wk) ?? [];
    const logged = this.sink ? kinds.includes('export_daily') : this.localWarns.has(wk);
    const warn80 = shouldLogWarn80(used, limit, logged);
    if (this.sink) {
      const rows = this.sink.usage.get(wk) ?? [];
      let usage = rows.find((item) => item.key === 'export_daily');
      if (!usage) {
        usage = { key: 'export_daily', used: 0, reserved: 0 };
        rows.push(usage);
        this.sink.usage.set(wk, rows);
      }
      usage.used = used;
      usage.reserved = reserved;
      if (warn80) {
        kinds.push('export_daily');
        this.sink.warns.set(wk, kinds);
      }
    } else if (warn80) {
      this.localWarns.add(wk);
    }
    if (warn80 && this.sink) {
      try {
        await trackServerEvent(this.sink, userId, 'quota_warn', {
          key: 'export_daily',
          used,
          limit,
        });
      } catch {
        // 埋点失败不改变结算结果。
      }
    }
    return { remaining: Math.max(0, limit - used - reserved), warn80 };
  }

  async release(userId: string, reservation: QuotaReservation): Promise<void> {
    const row = this.rows.get(reservation.id);
    if (!row || row.userId !== userId || row.status !== 'reserved') throw new Error('release');
    row.status = 'released';
  }
}

export function memoryPorts(
  limitOf: (userId: string) => Promise<number>,
  sink?: ExportWarnSink,
): {
  ports: ExportPorts;
  jobs: MemoryJobs;
  storage: MemoryStorage;
  quota: MemoryQuota;
} {
  const jobs = new MemoryJobs();
  const storage = new MemoryStorage();
  const quota = new MemoryQuota(limitOf, sink);
  return { ports: { jobs, storage, quota }, jobs, storage, quota };
}
