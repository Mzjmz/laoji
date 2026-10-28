/** 整理 / 上传错误 → 文案 key（AC-06-3 超时、上游 ai.failed、AC-06-4 次数用完、AC-05-2/3/5 上传） */
import { ApiError } from '@/lib/errors';
import type { CopyKey } from '@/lib/i18n';

export const ORGANIZE_LABEL = 'AI 整理';

export function organizeErrorKey(e: unknown): {
  key: CopyKey;
  vars?: Record<string, string | number>;
} {
  if (e instanceof ApiError) {
    if (e.code === 'AI_UPSTREAM_ERROR') return { key: 'ai.failed' };
    if (e.code === 'AI_TIMEOUT') return { key: 'organize.timeout' };
    if (e.code === 'QUOTA_EXCEEDED')
      return { key: 'quota.exhausted', vars: { 功能: ORGANIZE_LABEL } };
  }
  return { key: 'common.error' };
}

export function uploadErrorKey(
  e: unknown,
  ext = '',
): { key: CopyKey; vars?: Record<string, string | number> } {
  if (e instanceof ApiError) {
    if (e.code === 'SCANNED_PDF') return { key: 'upload.scanned_pdf' };
    if (e.code === 'PAYLOAD_TOO_LARGE') return { key: 'upload.too_large' };
    if (e.code === 'UNSUPPORTED_FILE_TYPE')
      return {
        key: 'upload.bad_type',
        vars: { ext: String((e.details as { ext?: string })?.ext ?? ext) },
      };
  }
  return { key: 'common.error' };
}
