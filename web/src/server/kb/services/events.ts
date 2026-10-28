import { invalid } from '@/server/http/respond';
import type { Ctx } from '../context';
import type { EventRow, Repo } from '../repo/types';
import { filterEventProps, omitPrepSecrets } from '../events/whitelist';
import { asObject, optStr, str } from '@/server/http/validate';

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const MAX_EVENTS = 50;
const MAX_PROPS_BYTES = 4096;
const CTX_KEYS = ['page', 'app_version', 'session_id'] as const;

function parseCtx(v: unknown): Record<(typeof CTX_KEYS)[number], string> {
  const o = asObject(v, 'ctx');
  for (const k of Object.keys(o))
    if (!(CTX_KEYS as readonly string[]).includes(k)) throw invalid(`ctx.${k}`, 'unknown_field');
  const [page, app_version, session_id] = CTX_KEYS.map((k) => str(o[k], `ctx.${k}`));
  return { page, app_version, session_id };
}

/**
 * POST /events：允许匿名；单次 1–50 条、props ≤4KB；返回 202。
 * 白名单外的事件（含仅服务端事件）静默丢弃，白名单外的 props 键丢弃（裁定 §3）。
 * 可选 ctx（openapi 2.3.0）：出现时 page/app_version/session_id 均为必填字符串，未知字段 400；
 * session_id/app_version 并入每条 props（公共属性），page 作为事件未带 page 时的默认值。
 */
export async function trackEvents(
  repo: Repo,
  userId: string | null,
  body: unknown,
): Promise<number> {
  const b = asObject(body);
  const anon = optStr(b.anon_id, 'anon_id', { max: 64 }) ?? null;
  const ctx = b.ctx === undefined ? null : parseCtx(b.ctx);
  if (!Array.isArray(b.events) || b.events.length < 1) throw invalid('events', 'min_items_1');
  if (b.events.length > MAX_EVENTS) throw invalid('events', `max_items_${MAX_EVENTS}`);
  const rows: EventRow[] = [];
  b.events.forEach((raw, i) => {
    const e = asObject(raw, `events[${i}]`);
    if (typeof e.name !== 'string' || !NAME_RE.test(e.name))
      throw invalid(`events[${i}].name`, 'pattern');
    const props = e.props === undefined ? {} : asObject(e.props, `events[${i}].props`);
    if (new TextEncoder().encode(JSON.stringify(props)).length > MAX_PROPS_BYTES)
      throw invalid(`events[${i}].props`, 'max_bytes_4096');
    const page = optStr(e.page, `events[${i}].page`, { max: 100 }) ?? ctx?.page ?? null;
    let clientTs: string | null = null;
    if (e.client_ts !== undefined) {
      if (typeof e.client_ts !== 'string' || Number.isNaN(Date.parse(e.client_ts)))
        throw invalid(`events[${i}].client_ts`, 'date_time');
      clientTs = new Date(e.client_ts).toISOString();
    }
    const merged = ctx
      ? { ...props, session_id: ctx.session_id, app_version: ctx.app_version }
      : props;
    const kept = filterEventProps(e.name, merged, 'client');
    if (kept)
      rows.push({
        user_id: userId,
        anon_id: anon,
        name: e.name,
        props: kept,
        page,
        client_ts: clientTs,
      });
  });
  if (rows.length) await repo.insertEvents(rows);
  return rows.length;
}

/** 能写 event 行即可。Repo 满足；登录发码没有 KB Repo，只挂这一段。 */
export interface EventSink {
  insertEvents(rows: EventRow[]): Promise<void>;
}

/** 服务端埋点（BE-6/8/10 等调用）：同一份白名单过滤。未知事件直接忽略。 */
export async function trackServerEvent(
  repo: EventSink,
  userId: string | null,
  name: string,
  props: Record<string, unknown>,
  createdAt?: string,
): Promise<void> {
  const kept = filterEventProps(name, props, 'server');
  if (kept)
    await repo.insertEvents([
      {
        user_id: userId,
        anon_id: null,
        name,
        props: kept,
        page: null,
        client_ts: null,
        ...(createdAt ? { created_at: createdAt } : {}),
      },
    ]);
}

/**
 * 主流程上的服务端埋点。写入失败只记 code 和事件名，不抛出。
 * 不记 props：里面可能有调用方刚解析出的短字段，失败原因也可能回显原文。
 */
export async function emitServerEvent(
  repo: EventSink,
  userId: string | null,
  name: string,
  props: Record<string, unknown>,
): Promise<void> {
  try {
    await trackServerEvent(repo, userId, name, props);
  } catch {
    console.error(JSON.stringify({ code: 'EVENT_WRITE_FAILED', name }));
  }
}

/**
 * 成功和失败各记一条。调用方只往 props 放白名单字段；success 与 duration_ms 在这里写。
 * 埋点失败不改变原来的返回值或错误。
 */
export async function runTracked<T>(
  ctx: Ctx,
  name: string,
  run: (props: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const props: Record<string, unknown> = {};
  const started = ctx.clock.now().getTime();
  const stamp = (success: boolean) => {
    props.success = success;
    props.duration_ms = Math.max(0, ctx.clock.now().getTime() - started);
  };
  try {
    const result = await run(props);
    stamp(true);
    await emitServerEvent(ctx.repo, ctx.userId, name, props);
    return result;
  } catch (e) {
    stamp(false);
    await emitServerEvent(ctx.repo, ctx.userId, name, props);
    throw e;
  }
}

/**
 * 面试准备埋点。先丢掉调用方声明的 JD / 简历 / 自述原文，再走白名单。
 * 未知事件与 trackServerEvent 一样忽略。createdAt 写入 event.created_at，供按上海日计数。
 */
export async function trackPrepEvent(
  repo: EventSink,
  userId: string | null,
  name: string,
  props: Record<string, unknown>,
  secrets: readonly string[] = [],
  createdAt?: string,
): Promise<void> {
  await trackServerEvent(repo, userId, name, omitPrepSecrets(props, secrets), createdAt);
}

/** /events 限流（openapi 2.3.0）：每 IP 120 次/分钟；登录时另按用户 60 次/分钟，两者都要过。 */
export const EVENTS_RATE_IP = { limit: 120, windowSec: 60 } as const;
export const EVENTS_RATE_USER = { limit: 60, windowSec: 60 } as const;

/** 取客户端 IP：Vercel 下 x-forwarded-for 第一个；取不到用 'unknown'（共享一个桶）。日志不记 IP。 */
export function clientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  return (xff?.split(',')[0] ?? req.headers.get('x-real-ip') ?? 'unknown').trim() || 'unknown';
}
