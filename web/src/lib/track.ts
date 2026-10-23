/**
 * 前端埋点最小封装（PRD 附录 D「上报方=前端」的事件；服务端事件不在这里报）。
 * 隐私：props 只允许白名单键，值只能是 number/boolean/短枚举字符串；JD、简历、自述、题目、正文、检索词一律不进。
 */
import packageJson from '../../package.json';
import { request } from '@/lib/api/client';

/** 与 web/package.json version 对齐；构建可由 NEXT_PUBLIC_APP_VERSION 覆盖。 */
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || packageJson.version;

export const FRONTEND_EVENTS = {
  page_view: ['page'],
  login_click: ['method'],
  login_success: ['method'],
  login_fail: ['fail_reason'],
  wechat_login_placeholder_click: ['page', 'device', 'is_new_visitor'],
  onboarding_complete: ['roles', 'skipped'],
  search: ['mode', 'result_count', 'latency_ms'],
  qa_feedback: ['value', 'answer_id', 'job_card_id'],
  question_expand: ['category'],
  question_mark: ['status'],
  checklist_item_check: ['job_card_id', 'checklist_item_id'],
  checklist_to_entry: ['job_card_id', 'checklist_item_id'],
  ppt_step_enter: ['step'],
  quota_blocked_click: ['key'],
  achievement_placeholder_click: ['position'],
} as const;
export type FrontendEvent = keyof typeof FRONTEND_EVENTS;
type Val = string | number | boolean | null | string[];
/** 形状对齐 openapi EventInput（name/props/page/client_ts）。 */
export interface TrackedEvent {
  name: FrontendEvent;
  props: Record<string, Val>;
  client_ts: string;
  page?: string;
}
/**
 * 批次请求体上的公共上下文。page / app_version / session_id 不进 props
 *（props 仍按事件白名单过滤，避免正文和未声明键）。
 */
export interface TrackContext {
  page: string;
  app_version: string;
  session_id: string;
}
export interface TrackRequestBody {
  anon_id: string;
  events: TrackedEvent[];
  ctx: TrackContext;
}

const MAX_BATCH = 50,
  MAX_BYTES = 4096,
  MAX_STR = 64;
const queue: TrackedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let sender: (body: TrackRequestBody) => Promise<unknown> = (body) =>
  request('post', '/events', { body });
export const _setSender = (fn: typeof sender) => {
  sender = fn;
};
export const _queue = () => queue;

const rid = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
const store = () => (typeof localStorage === 'undefined' ? null : localStorage);
const SESSION_KEY = 'laoji_session_id';
let memSession: string | null = null;

/** 当前页路径，最长 100（对齐 EventInput.page）。无 location 时为空串。 */
export function currentPage(): string {
  if (typeof location === 'undefined' || !location?.pathname) return '';
  return location.pathname.slice(0, 100);
}

/**
 * 本次浏览器会话 id。优先 sessionStorage（关标签即失效）；
 * 无 sessionStorage（单测 / SSR）时用模块内内存，不写入 localStorage。
 */
export function sessionId(): string {
  const ss = typeof sessionStorage === 'undefined' ? null : sessionStorage;
  if (!ss) {
    memSession ??= rid();
    return memSession;
  }
  let v = ss.getItem(SESSION_KEY);
  if (!v) {
    v = rid();
    ss.setItem(SESSION_KEY, v);
  }
  return v;
}

/** 单测隔离：清掉无 sessionStorage 时的内存会话。 */
export function _resetSession() {
  memSession = null;
}
export function anonId(): string {
  const s = store();
  let v = s?.getItem('laoji_anon_id');
  if (!v) {
    v = rid();
    s?.setItem('laoji_anon_id', v);
  }
  return v;
}

/** 公共属性：device（mobile/tablet/desktop，按 UA + 视口）与 is_new_visitor（首次见到 anon_id 的会话）。 */
export function device(): 'mobile' | 'tablet' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'mobile';
  return typeof innerWidth === 'number' && innerWidth < 768 ? 'mobile' : 'desktop';
}
let newVisitor: boolean | null = null;
export function isNewVisitor(): boolean {
  if (newVisitor !== null) return newVisitor;
  const s = store();
  newVisitor = !s?.getItem('laoji_anon_id');
  anonId();
  return newVisitor;
}
/** 自动补的公共属性（仅当该事件白名单包含这些键时才会保留）。 */
const common = () => ({ device: device(), is_new_visitor: isNewVisitor() });

export function sanitize(
  name: FrontendEvent,
  props: Record<string, unknown> = {},
): Record<string, Val> {
  const allow: readonly string[] = FRONTEND_EVENTS[name];
  const out: Record<string, Val> = {};
  for (const k of allow) {
    const v = props[k];
    if (v === undefined) continue;
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string' && v.length <= MAX_STR) out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= MAX_STR))
      out[k] = v as string[];
  }
  return out;
}

export function track(name: FrontendEvent, props: Record<string, unknown> = {}) {
  if (!(name in FRONTEND_EVENTS)) return;
  const ev: TrackedEvent = {
    name,
    props: sanitize(name, { ...common(), ...props }),
    client_ts: new Date().toISOString(),
    page: currentPage() || undefined,
  };
  if (JSON.stringify(ev).length > MAX_BYTES) return;
  queue.push(ev);
  if (queue.length >= MAX_BATCH) void flush();
  else if (!timer) timer = setTimeout(() => void flush(), 5000);
}

export async function flush() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  while (queue.length) {
    const batch = queue.splice(0, MAX_BATCH);
    try {
      await sender({
        anon_id: anonId(),
        events: batch,
        ctx: { page: currentPage(), app_version: APP_VERSION, session_id: sessionId() },
      });
    } catch {
      /* 埋点失败不影响业务，丢弃 */
    }
  }
}
