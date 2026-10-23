import type { components } from '@/api/generated/schema';

export type ErrorCode = components['schemas']['Error']['code'];

const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  ACCOUNT_DISABLED: 403,
  NOT_FOUND: 404,
  CONFLICT_NAME_EXISTS: 409,
  LIMIT_EXCEEDED: 409,
  STATE_CONFLICT: 409,
  RATE_LIMITED: 429,
  FEATURE_DISABLED: 403,
  INTERNAL_ERROR: 500,
};

/** 服务端统一错误：响应体 { error: { code, message, details?, request_id } }（开发规范 §7）。 */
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
    return STATUS[this.code] ?? 500;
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
    error: {
      code: e.code,
      message: e.message,
      ...(e.details ? { details: e.details } : {}),
      request_id: requestId,
    },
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
