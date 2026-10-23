import { invalid } from '@/server/http/respond';
import type { EventRow, Repo } from '../repo/types';
import { filterEventProps } from '../events/whitelist';
import { asObject, optStr } from '@/server/http/validate';

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const MAX_EVENTS = 50;
const MAX_PROPS_BYTES = 4096;

/**
 * POST /events：允许匿名；单次 1–50 条、props ≤4KB；返回 202。
 * 白名单外的事件（含仅服务端事件）静默丢弃，白名单外的 props 键丢弃（裁定 §3）。
 */
export async function trackEvents(
  repo: Repo,
  userId: string | null,
  body: unknown,
): Promise<number> {
  const b = asObject(body);
  const anon = optStr(b.anon_id, 'anon_id', { max: 64 }) ?? null;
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
    const page = optStr(e.page, `events[${i}].page`, { max: 100 }) ?? null;
    let clientTs: string | null = null;
    if (e.client_ts !== undefined) {
      if (typeof e.client_ts !== 'string' || Number.isNaN(Date.parse(e.client_ts)))
        throw invalid(`events[${i}].client_ts`, 'date_time');
      clientTs = new Date(e.client_ts).toISOString();
    }
    const kept = filterEventProps(e.name, props, 'client');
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

/** 服务端埋点（BE-6/8/10 等调用）：同一份白名单过滤。未知事件直接忽略。 */
export async function trackServerEvent(
  repo: Repo,
  userId: string | null,
  name: string,
  props: Record<string, unknown>,
): Promise<void> {
  const kept = filterEventProps(name, props, 'server');
  if (kept)
    await repo.insertEvents([
      { user_id: userId, anon_id: null, name, props: kept, page: null, client_ts: null },
    ]);
}

/** 按 IP 限流参数（TODO(confirm): 阈值待架构师确认，暂定每 IP 每分钟 120 次请求）。 */
export const EVENTS_RATE = { limit: 120, windowSec: 60 } as const;

/** 取客户端 IP：Vercel 下 x-forwarded-for 第一个；取不到用 'unknown'（共享一个桶）。日志不记 IP。 */
export function clientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  return (xff?.split(',')[0] ?? req.headers.get('x-real-ip') ?? 'unknown').trim() || 'unknown';
}
