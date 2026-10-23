import 'server-only';
// BE-6 把 ApiError 转成统一错误响应（含 request_id，开发规范 §7）
import type { ApiError } from './errors';

export function apiErrorResponse(e: ApiError): Response {
  const requestId = crypto.randomUUID();
  return Response.json(
    { error: { ...e.body.error, request_id: requestId } },
    { status: e.status, headers: { 'x-request-id': requestId } },
  );
}
