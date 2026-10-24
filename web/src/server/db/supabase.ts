import 'server-only';
// 统一 Supabase 客户端（L3 维护，全部后端线共用）。环境变量：SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_SERVICE_ROLE_KEY。
// 禁止 NEXT_PUBLIC_ 前缀暴露 service_role（开发规范 §8）。
import { createServerClient, parseCookieHeader } from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from '@/server/http/respond';
import { isNonProdAppEnv } from '@/server/testConfig/env';

export type Env = Record<string, string | undefined>;

function need(env: Env, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`supabase env missing: ${key}`); // 只报键名，不带值
  return v;
}

function bearer(req: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '');
  return m ? m[1].trim() : null;
}

/**
 * 按当前用户身份访问、受 RLS 约束的客户端（@supabase/ssr）。
 * 身份来源：优先 Authorization: Bearer <access_token>（openapi bearerAuth），否则请求 Cookie 中的 Supabase 会话。
 * 每个请求新建一个，不跨请求复用；route handler 内不回写 Cookie（会话刷新由 /auth/* 负责）。
 */
export function getUserClient(req: Request, env: Env = process.env): SupabaseClient {
  const token = bearer(req);
  return createServerClient(need(env, 'SUPABASE_URL'), need(env, 'SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () =>
        parseCookieHeader(req.headers.get('cookie') ?? '').map((c) => ({
          name: c.name,
          value: c.value ?? '',
        })),
      setAll: () => {},
    },
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
}

let service: SupabaseClient | null = null;
/** service_role 客户端：绕过 RLS，只供服务端内部（system_config、限额 RPC、后台任务）使用，查询必须显式带 user_id 条件。 */
export function getServiceClient(env: Env = process.env): SupabaseClient {
  if (env !== process.env) {
    return createClient(need(env, 'SUPABASE_URL'), need(env, 'SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  service ??= createClient(need(env, 'SUPABASE_URL'), need(env, 'SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return service;
}

/** L1 rate-limit 依赖的最小 RPC 接口（合并 L1-0009-rpc-r2 时并入）。 */
export interface ServiceRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { message: string } | null;
  }>;
}

let injected: ServiceRpcClient | null = null;
/** 测试注入点（L1 单测用 setServiceClient 注入假客户端）。 */
export function setServiceClient(client: ServiceRpcClient | null): void {
  injected = client;
}
/**
 * 限流等 RPC 用的 service 客户端：注入的优先（单测）；否则配了 SUPABASE_URL + SERVICE_ROLE_KEY 用真客户端。
 * 都没有时，仅 isNonProdAppEnv（APP_ENV 恰好 staging 或 dev，且 VERCEL_ENV 不是 production）返回 null，调用方退回内存。
 * 其余（未设置、拼错、prod、production、Staging、VERCEL_ENV=production）记 service_rpc_client_missing（不含密钥）
 * 并抛 HttpError INTERNAL_ERROR（500），不许退回内存。不再用 isProd 做这个判断。
 */
export function getServiceRpcClient(env: Env = process.env): ServiceRpcClient | null {
  if (injected) return injected;
  if (env['SUPABASE_URL'] && env['SUPABASE_SERVICE_ROLE_KEY']) {
    const c = getServiceClient(env);
    return { rpc: (fn, args) => c.rpc(fn, args) };
  }
  if (!isNonProdAppEnv(env)) {
    console.error(JSON.stringify({ code: 'INTERNAL_ERROR', reason: 'service_rpc_client_missing' }));
    throw new HttpError('INTERNAL_ERROR', '服务暂不可用');
  }
  return null;
}
