// BE-6 DELETE /files/{fileId}：别人的/不存在一律 404（规范 §7 FORBIDDEN 按 not_found）
import { apiError, type ApiError } from './errors';
import type { FileRepo, FileStorage } from './ports';
import type { Logger } from './safe-log';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleDeleteFile(
  deps: { repo: FileRepo; storage: FileStorage; log: Logger },
  userId: string,
  fileId: string,
): Promise<{ status: 204 } | ApiError> {
  if (!UUID.test(fileId)) return apiError(404, 'NOT_FOUND', 'not found');
  const row = await deps.repo.getUploadFile(userId, fileId);
  if (!row || row.resume_deleted_at) return apiError(404, 'NOT_FOUND', 'not found');
  if (row.purpose === 'resume') {
    if (!(await deps.repo.resumeDelete(userId, fileId)))
      return apiError(404, 'NOT_FOUND', 'not found');
  }
  if (!row.file_deleted_at || row.purpose === 'resume') {
    try {
      await deps.storage.remove(row.storage_key);
    } catch {
      deps.log('file_delete_storage_failed', { user_id: userId, upload_file_id: fileId });
      await deps.repo
        .updateUploadFile(userId, fileId, { delete_attempts: row.delete_attempts + 1 })
        .catch(() => undefined);
    }
  }
  if (row.purpose !== 'resume') await deps.repo.deleteUploadFileRow(userId, fileId);
  deps.log('file_deleted', { user_id: userId, upload_file_id: fileId });
  return { status: 204 };
}
