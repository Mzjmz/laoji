import type {
  ExportJob,
  ExportPorts,
  JobPatch,
  NewExportJob,
  QuotaReservation,
} from '@/server/export/ports';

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

  constructor(private readonly limitOf: (userId: string) => Promise<number>) {}

  private used(userId: string): number {
    let n = 0;
    for (const row of this.rows.values()) {
      if (row.userId === userId && row.status !== 'released') n += 1;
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

  async settle(userId: string, reservation: QuotaReservation): Promise<void> {
    const row = this.rows.get(reservation.id);
    if (!row || row.userId !== userId || row.status !== 'reserved') throw new Error('settle');
    row.status = 'settled';
  }

  async release(userId: string, reservation: QuotaReservation): Promise<void> {
    const row = this.rows.get(reservation.id);
    if (!row || row.userId !== userId || row.status !== 'reserved') throw new Error('release');
    row.status = 'released';
  }
}

export function memoryPorts(limitOf: (userId: string) => Promise<number>): {
  ports: ExportPorts;
  jobs: MemoryJobs;
  storage: MemoryStorage;
  quota: MemoryQuota;
} {
  const jobs = new MemoryJobs();
  const storage = new MemoryStorage();
  const quota = new MemoryQuota(limitOf);
  return { ports: { jobs, storage, quota }, jobs, storage, quota };
}
