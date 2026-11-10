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
  | 'default'
  | 'prep'
  | 'resume'
  | 'qa'
  | 'ppt'
  | 'organize'
  | 'export'
  | 'space'
  | 'job_cards'
  | 'conversation';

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

const DETAIL_PROPS = ['field', 'reason', 'scope', 'key', 'category', 'resource'] as const;

/** 对照表 details 里的 field= / reason= / scope= / key= / category= / resource=。 */
function constraintValues(details: string): string[] {
  const re = /(?:details\.)?(?:field|reason|scope|key|category|resource)=([A-Za-z0-9_.*-]+)/g;
  const out: string[] = [];
  for (const m of details.matchAll(re)) if (m[1]) out.push(m[1]);
  return out;
}

/**
 * 参与选行的 details 值。category 与 categories 视为同一条限制。
 * too_long、max_length、max_length_<n> 都记成超长，文案本身不写死数字。
 */
function detailSignals(d: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  for (const prop of DETAIL_PROPS) {
    const v = d[prop];
    if (typeof v === 'string' && v) out.add(v);
  }
  if ('category' in d || 'categories' in d || out.has('category') || out.has('categories')) {
    out.add('category');
    out.add('categories');
  }
  const lengthHit = [...out].some(
    (v) => v === 'too_long' || v === 'max_length' || v.startsWith('max_length_'),
  );
  if (lengthHit) out.add('max_length');
  return out;
}

function signalsMeet(expected: string, signals: Set<string>): boolean {
  if (expected.endsWith('*')) {
    const prefix = expected.slice(0, -1);
    for (const value of signals) if (value.startsWith(prefix)) return true;
    return false;
  }
  return signals.has(expected);
}

/** 约束全部命中时返回个数；没有约束的行是 0（该 code 的默认行）；对不上是 -1。 */
function matchScore(details: string, signals: Set<string>): number {
  const values = constraintValues(details);
  if (values.length === 0) return 0;
  return values.every((v) => signalsMeet(v, signals)) ? values.length : -1;
}

type MappedRow = (typeof ERROR_TABLE)[number];

/** 约束更多的行优先。都不中时用没有约束的默认行；全是约束行则退回该 code 的第一行。 */
function selectErrorRow(rows: readonly MappedRow[], signals: Set<string>): MappedRow | undefined {
  if (rows.length === 0) return undefined;
  let best: MappedRow | undefined;
  let bestScore = 0;
  let fallback: MappedRow | undefined;
  for (const row of rows) {
    const score = matchScore(row.details, signals);
    if (score === 0) {
      fallback ??= row;
      continue;
    }
    if (score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best ?? fallback ?? rows[0];
}

function isCategoryLimit(d: Record<string, unknown>): boolean {
  return detailSignals(d).has('category');
}

/**
 * 带 resource 的超长先按 resource 分流，压过 field=title 的岗位卡行。
 * conversation 用 common.too_long。prep 和无 resource 仍走对照表（岗位名称仍是 prep.title_too_long）。
 */
function maxLengthByResource(
  code: string,
  d: Record<string, unknown>,
  signals: Set<string>,
): string | undefined {
  if (code !== 'VALIDATION_ERROR' || !signals.has('max_length')) return undefined;
  if (d.resource === 'profile') return 'profile.nickname_too_long';
  if (d.resource === 'entry') return 'entry.too_long';
  if (d.resource === 'conversation') return 'common.too_long';
  return undefined;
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
      // export.link_expired 只在 ctx=export。无 reason 或其它 reason 走通用已失效。
      if (ctx === 'export') return 'export.link_expired';
      return 'common.expired';
    case 'OTP_EXPIRED':
      // 连错 5 次作废带 reason=invalidated；超时或其它 reason 仍是过期。
      return d.reason === 'invalidated' ? 'auth.code_invalidated' : 'auth.code_expired';
    case 'RATE_LIMITED':
      return pick(
        keys,
        ctx === 'prep' || d.scope === 'jobprep' ? 'prep.too_fast' : 'auth.rate_limited',
      );
    case 'SCANNED_PDF':
      return pick(keys, ctx === 'resume' ? 'prep.resume_parse_failed' : 'upload.scanned_pdf');
    case 'LIMIT_EXCEEDED':
      if (isCategoryLimit(d)) return 'category.limit';
      if (d.resource === 'entry') return 'entry.limit';
      return pick(
        keys,
        ctx === 'job_cards' || ctx === 'prep' ? 'prep.job_cards_full' : 'space.limit',
      );
    case 'AI_CIRCUIT_OPEN':
      return pick(keys, ctx === 'prep' ? 'prep.circuit_open' : 'ai.circuit_open');
    case 'AI_UPSTREAM_ERROR':
      return pick(
        keys,
        (
          {
            prep: 'prep.failed',
            qa: 'qa.interrupted',
            ppt: 'ppt.failed',
            organize: 'ai.failed',
          } as Record<string, string>
        )[ctx],
      );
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
    case 'EXPORT_EMPTY':
      return 'export.empty';
    case 'VALIDATION_ERROR': {
      const signals = detailSignals(d);
      if (signals.has('max_length')) {
        if (d.resource === 'profile') return 'profile.nickname_too_long';
        if (d.resource === 'entry') return 'entry.too_long';
        if (d.resource === 'prep' || typeof d.resource !== 'string') {
          if (signals.has('company')) return 'prep.company_too_long';
          if (signals.has('jd_text')) return 'prep.jd_too_long';
          if (signals.has('title')) return 'prep.title_too_long';
          if (signals.has('book_author')) return 'conversation.book_author_too_long';
          if (signals.has('book_title')) return 'conversation.book_title_too_long';
        }
        return 'common.too_long';
      }
      if (signals.has('jd_text')) return 'prep.jd_too_short';
      return validationFields(d).some((name) => name === 'email' || name.endsWith('.email'))
        ? 'auth.email_invalid'
        : 'common.error';
    }
    default:
      return keys[0];
  }
}

/** 问答 504。附录 F 无此句。只用于 resolveError(AI_TIMEOUT, 'qa')。 */
export const QA_TIMEOUT_HINT = '答案可能还在生成，稍后刷新看看';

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
  const signals = detailSignals(d);
  const rows = ERROR_TABLE.filter((r) => r.code === body.code);
  const row = selectErrorRow(rows, signals);
  const keys: readonly string[] = row?.keys ?? [];
  // 命中的单 key 行直接用表里的文案；多 key 行仍按场景在 chooseKey 里选。
  const specificKey =
    row && matchScore(row.details, signals) > 0 && keys.length === 1 ? keys[0] : undefined;
  // resource=profile|entry|conversation 的超长要压过 field 行（条目标题、岗位名称、会话标题都是 field=title）。
  const resourceLengthKey = maxLengthByResource(body.code, d, signals);
  const key = (resourceLengthKey ??
    specificKey ??
    chooseKey(body.code, keys, d, ctx) ??
    'common.error') as CopyKey;
  const auto: Record<string, string | number> = {};
  if (typeof d.remaining_attempts === 'number') auto.n = d.remaining_attempts;
  if (body.code === 'AI_TIMEOUT' && ctx === 'qa')
    return { key: 'common.error', text: QA_TIMEOUT_HINT, display: 'inline', cell: row?.cell ?? 'J5、S1（整理超时）' };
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
 * entry.limit 是 toast、不带小己。LIMIT_EXCEEDED 的其它行仍由页面渲染，不进这个集合。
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
  } else if (TOAST_CODES.has(body.code) || r.key === 'entry.limit') {
    sink.toast(r.text, r.key);
  }
  return r;
}
