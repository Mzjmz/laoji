import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient } from '@/server/db/supabase';
import { sweepExpiredExports, type ExportCleanupDeps } from '@/server/export/cleanup';
import { sweepExpiredPptFiles, type PptCleanupDeps } from '@/server/ppt/cleanup';
import { pptDownloadDb } from '@/server/ppt/download';
import { runResumeDailyCleanup } from '@/server/resume';

export const DAILY_SWEEP_NAMES = [
  'delete_originals',
  'sweepExpiredPptFiles',
  'sweepExpiredExports',
] as const;
export type DailySweepName = (typeof DAILY_SWEEP_NAMES)[number];
export interface DailyJobStatus {
  name: DailySweepName;
  ok: boolean;
  swept: number;
}
export type DailySweepFns = { [K in DailySweepName]: (now: Date) => Promise<number> };

const PPT_BUCKET = 'ppt';
const EXPORT_BUCKET = 'exports';
let injected: DailySweepFns | null = null;

export function setDailySweepFns(fns: DailySweepFns | null): void {
  injected = fns;
}

function safeError(err: unknown): string {
  if (!(err instanceof Error)) return 'error';
  if (err.message === 'storage remove failed' || /^db error [\w-]+$/.test(err.message)) {
    return err.message;
  }
  if (/^supabase env missing: [A-Z0-9_]+$/.test(err.message)) return err.message;
  return err.name;
}

function logCronFailed(job: string, err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'cron_failed',
      job: job.slice(0, 64),
      error: safeError(err).slice(0, 64),
    }),
  );
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
function idOf(value: unknown): string {
  const id = text(value);
  if (!id) throw new Error('db error bad_id');
  return id;
}

async function listed(query: PromiseLike<{ data: unknown; error: { code?: string } | null }>) {
  const found = await query;
  if (found.error) throw new Error(`db error ${found.error.code ?? 'unknown'}`);
  return (Array.isArray(found.data) ? found.data : []) as Record<string, unknown>[];
}

function objectStorage(db: SupabaseClient, bucket: string) {
  return {
    async remove(key: string) {
      const removed = await db.storage.from(bucket).remove([key]);
      if (removed.error) throw new Error('storage remove failed');
    },
  };
}

export function pptCleanupDeps(db: SupabaseClient = getServiceClient()): PptCleanupDeps {
  return {
    repo: {
      async findExpired(nowIso, limit) {
        const rows = await listed(
          db
            .from('ppt_project')
            .select('id,user_id,file_key,file_expires_at')
            .not('file_key', 'is', null)
            .lt('file_expires_at', nowIso)
            .limit(limit),
        );
        return rows.map((row) => {
          const fileKey = text(row.file_key);
          return {
            id: idOf(row.id),
            userId: idOf(row.user_id),
            fileKey,
            filePresent: fileKey !== null,
            fileExpiresAt: text(row.file_expires_at),
          };
        });
      },
      async markFileDeleted(row) {
        const updated = await db
          .from('ppt_project')
          .update({ file_key: null })
          .eq('id', row.id)
          .eq('user_id', row.userId);
        if (updated.error) throw new Error(`db error ${updated.error.code ?? 'unknown'}`);
        const mem = pptDownloadDb().rows.get(row.id);
        if (mem?.userId === row.userId) Object.assign(mem, { fileKey: null, filePresent: false });
      },
    },
    storage: objectStorage(db, PPT_BUCKET),
  };
}

export function exportCleanupDeps(db: SupabaseClient = getServiceClient()): ExportCleanupDeps {
  return {
    repo: {
      async findExpired(nowIso, limit) {
        const rows = await listed(
          db
            .from('export_job')
            .select('id,user_id,storage_path,file_key,expires_at')
            .or('storage_path.not.is.null,file_key.not.is.null')
            .lt('expires_at', nowIso)
            .limit(limit),
        );
        return rows.map((row) => ({
          id: idOf(row.id),
          user_id: idOf(row.user_id),
          storage_path: text(row.storage_path),
          file_key: text(row.file_key),
          expires_at: text(row.expires_at),
        }));
      },
      async markFileDeleted(row) {
        const updated = await db
          .from('export_job')
          .update({ storage_path: null, file_key: null })
          .eq('id', row.id)
          .eq('user_id', row.user_id);
        if (updated.error) throw new Error(`db error ${updated.error.code ?? 'unknown'}`);
      },
    },
    storage: objectStorage(db, EXPORT_BUCKET),
  };
}

function productionSweeps(): DailySweepFns {
  return {
    delete_originals: async (now) => (await runResumeDailyCleanup(now)).swept,
    sweepExpiredPptFiles: (now) => sweepExpiredPptFiles(now, pptCleanupDeps()),
    sweepExpiredExports: (now) => sweepExpiredExports(now, exportCleanupDeps()),
  };
}

export async function runDailySweeps(now = new Date()) {
  const fns = injected ?? productionSweeps();
  const jobs: DailyJobStatus[] = [];
  for (const name of DAILY_SWEEP_NAMES) {
    try {
      jobs.push({ name, ok: true, swept: await fns[name](now) });
    } catch (err) {
      logCronFailed(name, err);
      jobs.push({ name, ok: false, swept: 0 });
    }
  }
  return { swept: jobs.find((item) => item.name === 'delete_originals')?.swept ?? 0, jobs };
}
