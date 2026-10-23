import 'server-only';
import { getServiceRpcClient, type ServiceRpcClient } from '../db/supabase.js';

export interface RateLimitInput {
  key: string;
  limit: number;
  windowSec: number;
}
export interface RateLimitResult {
  ok: boolean;
  retryAfterSec: number;
}

interface Slot {
  start: number;
  windowSec: number;
  count: number;
}

const windows = new Map<string, Slot>();

/** 测试隔离用。生产多实例必须注入 Postgres 客户端，内存表不跨实例。 */
export function clearRateLimitMemory(): void {
  windows.clear();
}

function assertArgs(input: RateLimitInput): void {
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    !Number.isInteger(input.windowSec) ||
    input.windowSec < 1
  ) {
    throw new Error('invalid rate limit args');
  }
}

/** 固定窗口，与 rate_limit_hit 对齐：窗口起点按 unix 秒对齐。 */
export function memoryRateLimit(
  input: RateLimitInput,
  nowMs: number = Date.now(),
): RateLimitResult {
  assertArgs(input);
  const nowSec = Math.floor(nowMs / 1000);
  for (const [id, slot] of windows) {
    if (slot.start + slot.windowSec <= nowSec) windows.delete(id);
  }
  const start = nowSec - (nowSec % input.windowSec);
  const id = `${input.key}\0${start}`;
  const slot = windows.get(id) ?? { start, windowSec: input.windowSec, count: 0 };
  slot.count += 1;
  windows.set(id, slot);
  const ok = slot.count <= input.limit;
  const retryAfterSec = ok ? 0 : Math.max(1, start + input.windowSec - nowSec);
  return { ok, retryAfterSec };
}

function rowOf(data: unknown): { ok?: unknown; retry_after?: unknown } | undefined {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object') return undefined;
  return raw as { ok?: unknown; retry_after?: unknown };
}

async function postgresRateLimit(
  client: ServiceRpcClient,
  input: RateLimitInput,
): Promise<RateLimitResult> {
  assertArgs(input);
  const { data, error } = await client.rpc('rate_limit_hit', {
    p_key: input.key,
    p_limit: input.limit,
    p_window_sec: input.windowSec,
  });
  const row = rowOf(data);
  if (error || typeof row?.ok !== 'boolean' || typeof row.retry_after !== 'number') {
    throw new Error('rate_limit_hit failed');
  }
  return { ok: row.ok, retryAfterSec: row.ok ? 0 : Math.max(1, row.retry_after) };
}

/**
 * 已注入或已配置的 service 客户端走 Postgres rate_limit_hit。
 * getServiceRpcClient 只在 isNonProdAppEnv 且缺 service key / URL 时返回 null，此时退回本进程内存窗口。
 * 生产以及其余非白名单缺 key 时，getServiceRpcClient 抛 HttpError INTERNAL_ERROR（500）；
 * 这里不捕获，不能吞掉后退回内存。
 */
export async function rateLimit(input: RateLimitInput): Promise<RateLimitResult> {
  const client = getServiceRpcClient();
  if (client) return postgresRateLimit(client, input);
  return memoryRateLimit(input);
}
