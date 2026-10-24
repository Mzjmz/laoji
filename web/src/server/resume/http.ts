import 'server-only';
// BE-6 把 ApiError 转成扁平 openapi Error（{ code, message, details?, request_id }，开发规范 §7）
import { HttpError, errorResponse, newRequestId } from '@/server/http/respond';
import type { ApiError } from './errors';

export function apiErrorResponse(e: ApiError): Response {
  const { code, message, details } = e.body.error;
  return errorResponse(new HttpError(code, message, details), newRequestId());
}
