// BE-6 每日清理：pending 超过 30 秒的简历 ⇒ failed/timeout，清原文、删原文件、补终态埋点（裁定第 4 条）
import { emitRedactEvent, removeOriginal } from './upload-pipeline';
import type { FileRepo, FileStorage } from './ports';
import { REDACT_TIMEOUT_MS } from './timeout';
import type { Logger } from './safe-log';

export async function sweepStaleRedactPending(
  deps: { repo: FileRepo; storage: FileStorage; log: Logger },
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - REDACT_TIMEOUT_MS).toISOString();
  const rows = await deps.repo.findStalePending(cutoff, 500);
  for (const r of rows) {
    const row = await deps.repo.updateUploadFile(r.user_id, r.id, {
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
      extracted_text: null,
    });
    if (!row.file_deleted_at) await removeOriginal(deps, row);
    await emitRedactEvent(deps.repo, row.user_id, {
      upload_file_id: row.id,
      result: 'failed',
      fail_reason: 'timeout',
      redacted_count: null,
    });
  }
  deps.log('resume_pending_sweep', { task: 'BE-6', redacted_count: rows.length });
  return rows.length;
}
