// TODO(openapi): 等 app/api/openapi.yaml 2.3.0 的 PR 合入后，改成引用生成的类型
//   import type { components } from '@/api/generated/schema';
//   export type ErrorCode = components['schemas']['Error']['code'];
/** 错误码 → HTTP 状态，以 openapi 2.3.4 x-error-codes 为准（29 个）。RESUME_REDACT_FAILED 只留在内部日志。 */
export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  TERMS_NOT_AGREED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  ACCOUNT_DISABLED: 403,
  NOT_INVITED: 403,
  NOT_FOUND: 404,
  CONFLICT_NAME_EXISTS: 409,
  LIMIT_EXCEEDED: 409,
  STATE_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_FILE_TYPE: 415,
  SCANNED_PDF: 422,
  OTP_INVALID: 400,
  OTP_EXPIRED: 400,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  EMAIL_SEND_FAILED: 502,
  AI_UPSTREAM_ERROR: 502,
  AI_TIMEOUT: 504,
  AI_CIRCUIT_OPEN: 503,
  FEATURE_DISABLED: 403,
  RETRY_LIMIT: 429,
  RETRY_EXPIRED: 409,
  TASK_IN_PROGRESS: 409,
  RESUME_UPLOAD_DISABLED: 403,
  GONE: 410,
  EXPORT_EMPTY: 422,
  INTERNAL_ERROR: 500,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof ERROR_STATUS;
/** 运行时可遍历的错误码列表（顺序同 openapi Error.code enum）。 */
export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

/** 服务端统一错误：响应体扁平 { code, message, details?, request_id? }（openapi 2.3.0 Error，开发规范 §7）。 */
export class HttpError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: Record<string, unknown>,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
  get status(): number {
    return ERROR_STATUS[this.code];
  }
}

export const notFound = () => new HttpError('NOT_FOUND', '内容不存在或已删除');
export const invalid = (field: string, reason: string) =>
  new HttpError('VALIDATION_ERROR', '参数不正确', { field, reason });

export function newRequestId(): string {
  return crypto.randomUUID();
}

export function errorResponse(err: unknown, requestId: string): Response {
  const e =
    err instanceof HttpError ? err : new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  if (!(err instanceof HttpError)) {
    // 日志只记 request_id 与错误码（开发规范 §8，不记请求体）
    console.error(JSON.stringify({ request_id: requestId, code: 'INTERNAL_ERROR' }));
  }
  const body = {
    code: e.code,
    message: e.message,
    ...(e.details ? { details: e.details } : {}),
    request_id: requestId,
  };
  return Response.json(body, {
    status: e.status,
    headers: { 'x-request-id': requestId, ...(e.headers ?? {}) },
  });
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}
export function noContent(status = 204): Response {
  return new Response(null, { status });
}

export async function readJson(req: Request, optional = false): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) {
    if (optional) return {};
    throw invalid('body', 'required');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalid('body', 'invalid_json');
  }
}

/** route handler 包装：统一捕获错误、带 request_id。 */
export function handle<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    const rid = newRequestId();
    try {
      return await fn(req, ctx);
    } catch (err) {
      return errorResponse(err, rid);
    }
  };
}
