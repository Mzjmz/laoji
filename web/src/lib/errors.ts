import { COPY, ERROR_TABLE, type CopyKey } from './generated/error-map';
import type { components } from '@/api/generated/schema';

export type ApiErrorBody = components['schemas']['Error'];
export type ErrorCode = ApiErrorBody['code'];

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: ApiErrorBody,
    public retryAfter?: number,
  ) {
    super(body.message);
  }
  get code(): ErrorCode {
    return this.body.code;
  }
  get details(): Record<string, unknown> {
    return this.body.details ?? {};
  }
}

/** 调用方所处场景，用于在对照表同一行的多个 key 里选一个（规则见对照表「文案 key」列）。 */
export type ErrorContext =
  'default' | 'prep' | 'resume' | 'qa' | 'ppt' | 'organize' | 'export' | 'space' | 'job_cards';

export interface ResolvedError {
  key: CopyKey;
  text: string;
  display: string;
  cell: string;
}

const pick = (keys: readonly string[], want: string | undefined) =>
  (want && keys.find((k) => k === want)) || keys[0];

/** VALIDATION_ERROR 的字段：details.field、details.fields、details.errors[].field，或 details 自带 email 键。 */
function validationFields(d: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v) out.push(v);
  };
  push(d.field);
  if (Array.isArray(d.fields)) for (const f of d.fields) push(f);
  if (Array.isArray(d.errors)) {
    for (const item of d.errors) {
      if (item && typeof item === 'object') push((item as { field?: unknown }).field);
    }
  }
  if (Object.hasOwn(d, 'email')) out.push('email');
  return out;
}

function chooseKey(
  code: string,
  keys: readonly string[],
  d: Record<string, unknown>,
  ctx: ErrorContext,
): string | undefined {
  switch (code) {
    case 'RETRY_LIMIT':
      return d.scope === 'user' ? 'prep.retry_limit_user' : 'prep.retry_limit_card';
    case 'GONE':
      if (d.reason === 'file_deleted') return 'ppt.file_deleted';
      if (d.reason === 'entry_closed') return 'ppt.link_expired';
      return 'export.link_expired';
    case 'RATE_LIMITED':
      return pick(
        keys,
        ctx === 'prep' || d.scope === 'jobprep' ? 'prep.too_fast' : 'auth.rate_limited',
      );
    case 'SCANNED_PDF':
      return pick(keys, ctx === 'resume' ? 'prep.resume_parse_failed' : 'upload.scanned_pdf');
    case 'LIMIT_EXCEEDED':
      return pick(
        keys,
        ctx === 'job_cards' || ctx === 'prep' ? 'prep.job_cards_full' : 'space.limit',
      );
    case 'AI_CIRCUIT_OPEN':
      return pick(keys, ctx === 'prep' ? 'prep.circuit_open' : 'ai.circuit_open');
    case 'AI_UPSTREAM_ERROR':
    case 'AI_TIMEOUT':
      return pick(
        keys,
        (
          {
            prep: 'prep.failed',
            qa: 'qa.interrupted',
            ppt: 'ppt.failed',
            organize: 'organize.timeout',
          } as Record<string, string>
        )[ctx],
      );
    case 'VALIDATION_ERROR':
      return validationFields(d).some((name) => name === 'email' || name.endsWith('.email'))
        ? 'auth.email_invalid'
        : 'common.error';
    default:
      return keys[0];
  }
}

export function fillCopy(key: CopyKey, vars: Record<string, string | number> = {}): string {
  return (COPY[key] as string).replace(/\{(\w+|[^}]+)\}/g, (m, v) =>
    v in vars ? String(vars[v]) : m,
  );
}

export function resolveError(
  err: ApiError | ApiErrorBody,
  ctx: ErrorContext = 'default',
  vars: Record<string, string | number> = {},
): ResolvedError {
  const body = err instanceof ApiError ? err.body : err;
  const d = body.details ?? {};
  const rows = ERROR_TABLE.filter((r) => r.code === body.code);
  const row =
    (body.code === 'RETRY_LIMIT'
      ? rows.find((r) => r.details.includes(`scope=${d.scope ?? 'card'}`))
      : undefined) ??
    (body.code === 'GONE'
      ? rows.find((r) => typeof d.reason === 'string' && r.details.includes(d.reason))
      : undefined) ??
    rows[0];
  const keys: readonly string[] = row?.keys ?? [];
  const key = (chooseKey(body.code, keys, d, ctx) ?? 'common.error') as CopyKey;
  const auto: Record<string, string | number> = {};
  if (typeof d.remaining_attempts === 'number') auto.n = d.remaining_attempts;
  return {
    key,
    text: fillCopy(key in COPY ? key : 'common.error', { ...auto, ...vars }),
    display: row?.display ?? 'toast',
    cell: row?.cell ?? 'S39',
  };
}

/**
 * 对照表「提示方式」以 toast 为主的错误码（其余默认红字/空态/卡片，由页面渲染）。
 * QUOTA_EXCEEDED：对照表为「按钮置灰；已点击后才被拒时用 toast」——走到 handleApiError 即已点击，故 toast。
 */
const TOAST_CODES = new Set<string>([
  'UNAUTHORIZED',
  'STATE_CONFLICT',
  'INTERNAL_ERROR',
  'TASK_IN_PROGRESS',
  'QUOTA_EXCEEDED',
  'FEATURE_DISABLED',
  'RESUME_UPLOAD_DISABLED',
]);
/** 全局副作用出口：toast 与跳转由 Providers 注册，页面只调 handleApiError。 */
type Sink = { toast: (text: string, key: CopyKey) => void; toLogin: () => void };
let sink: Sink = { toast: () => {}, toLogin: () => {} };
export const registerErrorSink = (s: Sink) => {
  sink = s;
};
/**
 * 统一错误处理：按对照表「提示方式」—— 含 toast 的直接 toast；UNAUTHORIZED toast 后回 /login；
 * 其余（红字/空态/失败卡片）返回 ResolvedError 交给页面渲染。未知 code 兜底 common.error。
 */
export function handleApiError(
  e: unknown,
  ctx: ErrorContext = 'default',
  vars: Record<string, string | number> = {},
): ResolvedError {
  const body: ApiErrorBody =
    e instanceof ApiError
      ? e.body
      : { code: 'INTERNAL_ERROR', message: e instanceof Error ? e.message : String(e) };
  const r = resolveError(body, ctx, vars);
  if (body.code === 'UNAUTHORIZED') {
    sink.toast(r.text, r.key);
    sink.toLogin();
  } else if (TOAST_CODES.has(body.code)) {
    sink.toast(r.text, r.key);
  }
  return r;
}
