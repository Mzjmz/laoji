// 统一错误体 { error: { code, message, details? } }（开发规范 §7），code 取自 openapi
export type ApiErrorCode =
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'SCANNED_PDF'
  | 'RESUME_REDACT_FAILED'
  | 'RESUME_UPLOAD_DISABLED'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR';

export interface ApiError {
  status: 400 | 401 | 403 | 404 | 413 | 415 | 422;
  body: { error: { code: ApiErrorCode; message: string; details?: Record<string, unknown> } };
}
export const apiError = (
  status: ApiError['status'],
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): ApiError => ({
  status,
  body: { error: details ? { code, message, details } : { code, message } },
});
