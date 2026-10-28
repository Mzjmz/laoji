import 'server-only';
/** F12：file_expires_at < now 且 file_key 仍在才删。成功后 file_key=null、filePresent=false。失败只记日志。不接 cron，不加列。 */
const SWEEP_LIMIT = 500;

export interface PptStoredFile {
  id: string;
  userId: string;
  fileKey: string | null;
  filePresent: boolean;
  fileExpiresAt: string | null;
}
export interface PptCleanupDeps {
  repo: {
    findExpired(nowIso: string, limit: number): Promise<PptStoredFile[]>;
    /** 删除成功后把 file_key 置空且 filePresent=false。失败则抛。 */
    markFileDeleted(row: PptStoredFile): Promise<void>;
  };
  storage: { remove(key: string): Promise<void> };
  log?: (line: string) => void;
}
/** 本轮成功删除并打上已有标记的文件数。未过期或已无 file_key 的行跳过。 */
export async function sweepExpiredPptFiles(now: Date, deps: PptCleanupDeps): Promise<number> {
  const nowMs = now.getTime();
  const rows = await deps.repo.findExpired(now.toISOString(), SWEEP_LIMIT);
  let deleted = 0;
  for (const row of rows) {
    const at = row.fileExpiresAt ? Date.parse(row.fileExpiresAt) : Number.NaN;
    const key = row.fileKey;
    if (!(Number.isFinite(at) && at < nowMs) || !key) continue;
    try {
      await deps.storage.remove(key);
      await deps.repo.markFileDeleted(row);
      deleted += 1;
    } catch {
      (deps.log ?? console.error)(
        JSON.stringify({ code: 'PPT_FILE_DELETE_FAILED', user_id: row.userId, task_id: row.id }),
      );
    }
  }
  return deleted;
}
