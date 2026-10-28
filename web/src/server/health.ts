import 'server-only';
import { createClient } from '@supabase/supabase-js';

export type Env = Record<string, string | undefined>;

type DbClient = {
  from: (table: string) => {
    select: (...args: unknown[]) => {
      limit: (n: number) => PromiseLike<{ error: unknown }>;
    };
  };
};

/** 测试注入。生产为 null，deep=1 走一次 anon HEAD。 */
let probeOverride: (() => Promise<void>) | null = null;
let connectOverride: ((url: string, anonKey: string) => DbClient) | null = null;

export function setHealthProbe(probe: (() => Promise<void>) | null): void {
  probeOverride = probe;
}
export function setHealthConnect(
  connect: ((url: string, anonKey: string) => DbClient) | null,
): void {
  connectOverride = connect;
}

export function healthVersion(env: Env = process.env): string {
  const value = env.NEXT_PUBLIC_APP_VERSION;
  return typeof value === 'string' ? value : '';
}

function defaultConnect(url: string, anonKey: string): DbClient {
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as DbClient;
}

/**
 * 一次轻量查询：anon 对 public_config 做 HEAD，不读取行。
 * 失败一律抛固定错误，不带上游文案（可能含连接串或密钥）。
 */
export async function probeDatabase(env: Env = process.env): Promise<void> {
  if (probeOverride) return probeOverride();
  const url = env.SUPABASE_URL;
  const anonKey = env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('health_db_unavailable');
  const client = (connectOverride ?? defaultConnect)(url, anonKey);
  let error: unknown;
  try {
    const result = await client
      .from('public_config')
      .select('key', { head: true, count: 'exact' })
      .limit(1);
    error = result.error;
  } catch {
    throw new Error('health_db_unavailable');
  }
  if (error) throw new Error('health_db_unavailable');
}

const NO_STORE = { 'cache-control': 'no-store' };

/** GET /api/health。不读 Authorization。响应只有约定字段。 */
export async function healthResponse(req: Request, env: Env = process.env): Promise<Response> {
  const version = healthVersion(env);
  if (new URL(req.url).searchParams.get('deep') === '1') {
    try {
      await probeDatabase(env);
    } catch {
      console.error(JSON.stringify({ event: 'health_db_unavailable' }));
      return Response.json({ status: 'unavailable' }, { status: 503, headers: NO_STORE });
    }
  }
  return Response.json({ status: 'ok', version }, { status: 200, headers: NO_STORE });
}
