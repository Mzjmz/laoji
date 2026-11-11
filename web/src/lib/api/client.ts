import { ApiError, type ApiErrorBody } from '@/lib/errors';
import type { paths } from '@/api/generated/schema';
import { clearAccessToken, getAccessToken, notifySessionExpired, setAccessToken } from './session';

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api/v1';

/** 用户点停止时的 AbortSignal reason。卸页面不会使用。 */
export const USER_STOP_REASON = 'userStop';

let tokenGetter: () => string | null | undefined = getAccessToken;
/** @deprecated 兼容 FE-2 旧 session.ts；新代码用 setAccessToken（lib/api/session）。 */
export const setTokenGetter = (fn: typeof tokenGetter) => {
  tokenGetter = fn;
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type PathsWith<M extends Method> = {
  [P in keyof paths]: paths[P] extends Record<M, unknown> ? P : never;
}[keyof paths];

export interface RequestOptions {
  params?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** 不做 401 自动 refresh（/auth/* 自身使用） */
  noRefresh?: boolean;
}

export function buildUrl(path: string, opts: Pick<RequestOptions, 'params' | 'query'> = {}) {
  let url = path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(opts.params?.[k] ?? ''));
  const q = Object.entries(opts.query ?? {}).filter(([, v]) => v !== undefined);
  if (q.length) {
    url +=
      (url.includes('?') ? '&' : '?') +
      new URLSearchParams(q.map(([k, v]) => [k, String(v)])).toString();
  }
  return API_BASE + url;
}

/** 底层 fetch：同源 cookie + 内存 Bearer；返回原始 Response（SSE 用）。401 时 refresh 一次并重放。 */
export async function rawFetch(
  method: Method,
  path: string,
  opts: RequestOptions = {},
): Promise<Response> {
  const send = () => {
    const headers: Record<string, string> = { ...opts.headers };
    const token = tokenGetter();
    if (token) headers.Authorization = `Bearer ${token}`;
    const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    return fetch(buildUrl(path, opts), {
      method: method.toUpperCase(),
      headers,
      credentials: 'same-origin',
      signal: opts.signal,
      body:
        opts.body === undefined
          ? undefined
          : isForm
            ? (opts.body as FormData)
            : JSON.stringify(opts.body),
    });
  };
  let res = await send();
  if (res.status === 401 && !opts.noRefresh && !path.startsWith('/auth/')) {
    if (await refreshOnce()) res = await send();
    else {
      clearAccessToken();
      notifySessionExpired();
    }
  }
  return res;
}

let refreshing: Promise<boolean> | null = null;
/** 并发 401 共用同一次 refresh。 */
export function refreshOnce(): Promise<boolean> {
  refreshing ??= (async () => {
    await Promise.resolve();
    try {
      const r = await fetch(API_BASE + '/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!r.ok) return false;
      const s = (await r.json().catch(() => null)) as { access_token?: string } | null;
      setAccessToken(s?.access_token);
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** 网关自己吐的非 JSON 502/503：兜底体带 source=bare_gateway，页面据此只出一处红字。 */
function fallbackBody(res: Response): ApiErrorBody {
  const bare = res.status === 502 || res.status === 503;
  return {
    code: 'INTERNAL_ERROR',
    message: res.statusText,
    ...(bare ? { details: { source: 'bare_gateway', status: res.status } } : {}),
  };
}

/** 解析错误体：扁平 { code, message, details? }（openapi Error / 开发规范 §7）。 */
export async function toApiError(res: Response): Promise<ApiError> {
  let body: ApiErrorBody;
  try {
    body = (await res.json()) as ApiErrorBody;
    if (!body || typeof body.code !== 'string') body = fallbackBody(res);
  } catch {
    body = fallbackBody(res);
  }
  const ra = res.headers.get('Retry-After');
  return new ApiError(res.status, body, ra ? Number(ra) : undefined);
}

export async function request<T = unknown>(
  method: Method,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const res = await rawFetch(method, path, opts);
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}
