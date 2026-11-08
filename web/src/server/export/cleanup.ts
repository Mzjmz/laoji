import 'server-only';
import { EXPORT_STALE_MS } from './service';

/** F14：expires_at < now 且路径仍在才删。成功后 storage_path 与 file_key 置空。失败只记日志。不接 cron，不加列。 */
const SWEEP_LIMIT = 500;

export interface ExportStoredFile {
  id: string;
  user_id: string;
  storage_path: string | null;
  file_key: string | null;
  expires_at: string | null;
}
export interface ExportCleanupDeps {
  repo: {
    findExpired(nowIso: string, limit: number): Promise<ExportStoredFile[]>;
    /** 删除成功后把 storage_path 与 file_key 置空。失败则抛。 */
    markFileDeleted(row: ExportStoredFile): Promise<void>;
    /**
     * 条件更新 status 为 queued 或 generating 的行。
     * queued 比 created_at，generating 比 started_at，早于 cutoff 才写成 failed。
     * 返回 .select('id') 的行数，最多 limit 行。失败则抛。
     */
    failStale(cutoffIso: string, limit: number): Promise<number>;
  };
  storage: { remove(key: string): Promise<void> };
  log?: (line: string) => void;
}
/** 本轮成功删除并打上已有标记的文件数。未过期或路径已空的行跳过。 */
export async function sweepExpiredExports(now: Date, deps: ExportCleanupDeps): Promise<number> {
  const nowMs = now.getTime();
  const rows = await deps.repo.findExpired(now.toISOString(), SWEEP_LIMIT);
  let deleted = 0;
  for (const row of rows) {
    const at = row.expires_at ? Date.parse(row.expires_at) : Number.NaN;
    const keys = [...new Set([row.storage_path, row.file_key].filter((k) => k))] as string[];
    if (!(Number.isFinite(at) && at < nowMs) || keys.length === 0) continue;
    try {
      for (const key of keys) await deps.storage.remove(key);
      await deps.repo.markFileDeleted(row);
      deleted += 1;
    } catch {
      (deps.log ?? console.error)(
        JSON.stringify({
          code: 'EXPORT_FILE_DELETE_FAILED',
          user_id: row.user_id,
          task_id: row.id,
        }),
      );
    }
  }
  return deleted;
}

/** 卡住超过 EXPORT_STALE_MS 的排队或生成写成 failed。正好到达该时长的行不动。 */
export async function sweepStaleExports(now: Date, deps: ExportCleanupDeps): Promise<number> {
  const cutoffIso = new Date(now.getTime() - EXPORT_STALE_MS).toISOString();
  return deps.repo.failStale(cutoffIso, SWEEP_LIMIT);
}
