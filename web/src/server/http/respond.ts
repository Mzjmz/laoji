import type { components } from '@/api/generated/schema';
import { ROUTES } from '@/mocks/generated/routes';
import { redactLogText, scrubLogRecord } from './log-redact';

export type ErrorCode = components['schemas']['Error']['code'];
/** 错误码 → HTTP 状态，以 openapi 2.3.7 x-error-codes 为准（29 个）。RESUME_REDACT_FAILED 只留在内部日志。 */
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
} as const satisfies Record<ErrorCode, number>;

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

export function errorResponse(err: unknown, requestId: string, route?: string): Response {
  const e =
    err instanceof HttpError ? err : new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  if (!(err instanceof HttpError)) {
    // 未处理错误记 request_id、错误码、路由模板和错误名。不记原因正文。
    // 路由优先用已有路由表；否则纯数字、UUID、全 hex，或不少于 16 位且含数字的 base64url 段换成 :id。
    // 仅当 message 匹配 ^db error [\w-]{1,40}$ 时记 db_code。不记 error_code、请求体、请求头、cookie 或密钥。
    console.error(JSON.stringify(internalErrorLog(err, requestId, route)));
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

/** 纯数字；UUID；不少于 16 位的全 hex；或不少于 16 位且含数字的 base64url。 */
function isIdSegment(seg: string): boolean {
  if (/^\d+$/.test(seg)) return true;
  if (/^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(seg)) return true;
  if (/^[0-9a-fA-F]{16,}$/.test(seg)) return true;
  return /^(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}$/.test(seg);
}

/** 方法 + 路径模板，不含查询串。命中路由表时用模板，否则按段换成 :id。 */
function routeLabel(req: Request): string {
  const pathname = new URL(req.url).pathname;
  let prefix = '';
  if (pathname.startsWith('/api/v1/')) prefix = '/api/v1';
  else if (pathname.startsWith('/api/')) prefix = '/api';
  const got = prefix ? pathname.slice(prefix.length).split('/') : [];
  let best = '';
  let bestScore = -1;
  for (const route of prefix ? ROUTES : []) {
    if (route.method !== req.method.toLowerCase()) continue;
    const parts = route.path.split('/');
    if (parts.length !== got.length) continue;
    let score = 0;
    let ok = true;
    for (let i = 0; i < parts.length && ok; i++) {
      const part = parts[i] ?? '';
      const seg = got[i] ?? '';
      if (part.startsWith('{') && part.endsWith('}')) ok = seg !== '';
      else if (part === seg) score += 1;
      else ok = false;
    }
    if (!ok || score <= bestScore) continue;
    bestScore = score;
    best = prefix + parts.map((part) => (part.startsWith('{') ? ':id' : part)).join('/');
  }
  const segs = pathname.split('/').map((seg) => (isIdSegment(seg) ? ':id' : seg));
  return `${req.method} ${best || segs.join('/')}`;
}

function internalErrorLog(
  err: unknown,
  requestId: string,
  route?: string,
): Record<string, string | number | boolean | null> {
  const name = err instanceof Error && err.name ? err.name : 'Unknown';
  const logged = scrubLogRecord({ request_id: requestId, code: 'INTERNAL_ERROR' });
  if (route) {
    const safeRoute = redactLogText(route);
    if (safeRoute) logged.route = safeRoute;
  }
  logged.error_name = [...redactLogText(name)].slice(0, 80).join('') || 'Unknown';
  const message = err instanceof Error ? err.message : '';
  const dbCode = /^db error ([\w-]{1,40})$/.exec(message)?.[1];
  if (dbCode) logged.db_code = dbCode;
  return logged;
}

/** route handler 包装：统一捕获错误、带 request_id。 */
export function handle<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    const rid = newRequestId();
    try {
      return await fn(req, ctx);
    } catch (err) {
      return errorResponse(err, rid, routeLabel(req));
    }
  };
}
