// BE-6 每日清理：pending 超过 30 秒的简历 ⇒ failed/timeout，清原文、删原文件、补终态埋点（裁定第 4 条）
// 解析失败 / 扫描件原文件满 24h 删除（AC-09-33）；未满保留。
// 脱敏已成功但原文件仍在（删除失败）满 24h 走同一清扫（AC-09-31）。删除失败走 removeOriginal（L11）。
import { emitRedactEvent, notifyRedactWritten, removeOriginal } from './upload-pipeline';
import type { FileRepo, FileStorage } from './ports';
import { REDACT_TIMEOUT_MS } from './timeout';
import type { Logger } from './safe-log';

/** 解析失败原文件最长保留 24 小时（AC-09-33 / F09）。满此时长即删，差 1ms 仍留。 */
const PARSE_FAILED_RETAIN_MS = 24 * 60 * 60 * 1000;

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
    // 与上传失败同一条通知。有 pending 匹配就释放那一笔预留，不跑匹配、不计新的 jobprep。
    await notifyRedactWritten(row.user_id, row.id, 'failed');
  }
  deps.log('resume_pending_sweep', { task: 'BE-6', redacted_count: rows.length });
  return rows.length;
}

/**
 * 满 24h 仍留着的原文件：解析失败 / 扫描件，以及 redact_status=ok 但删除失败的行。
 * 成功删除记入返回值。删除再失败仍由 removeOriginal 记 L11。
 */
export async function sweepParseFailedOriginals(
  deps: { repo: FileRepo; storage: FileStorage; log: Logger },
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - PARSE_FAILED_RETAIN_MS).toISOString();
  const failed = await deps.repo.findParseFailedOriginals(cutoff, 500);
  const redactOk = await deps.repo.findRedactOkOriginals(cutoff, 500);
  const rows = [...failed, ...redactOk];
  let deleted = 0;
  for (const row of rows) {
    const updated = await removeOriginal(deps, row);
    if (updated.file_deleted_at) deleted += 1;
  }
  deps.log('resume_parse_fail_sweep', { task: 'BE-6', redacted_count: deleted });
  return deleted;
}
