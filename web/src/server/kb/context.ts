import { HttpError } from '@/server/http/respond';
import type { Clock } from './clock';
import { systemClock } from './clock';
import type { Repo } from './repo/types';
import { SupabaseRepo, supabaseTokenVerifier } from './repo/supabase';
import { getServiceClient, getUserClient } from '@/server/db/supabase';

/** 校验 Supabase access_token，返回 user_id；无效返回 null。 */
export interface TokenVerifier {
  verify(token: string): Promise<string | null>;
}

/** 与 L1 的 src/server/http/rate-limit.ts 同签名；L1 交付前由 setDeps 注入替身。 */
export type RateLimitFn = (o: {
  key: string;
  limit: number;
  windowSec: number;
}) => Promise<{ ok: boolean; retryAfterSec: number }>;

export interface Deps {
  repo: Repo;
  clock: Clock;
  tokens: TokenVerifier;
  rateLimit: RateLimitFn;
}
export interface Ctx {
  repo: Repo;
  clock: Clock;
  userId: string;
}

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/** 可选鉴权（/events 允许匿名）：无 token → null；有 token 但无效 → 401。 */
export async function optionalUser(req: Request, deps: Deps): Promise<string | null> {
  const t = bearer(req);
  if (!t) return null;
  const uid = await deps.tokens.verify(t);
  if (!uid) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  return uid;
}

/** 必须登录；账号禁用返回 403 ACCOUNT_DISABLED。 */
export async function requireUser(req: Request, deps: Deps): Promise<Ctx> {
  const uid = await optionalUser(req, deps);
  if (!uid) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  const p = await deps.repo.getProfile(uid);
  if (!p) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  if (p.status === 'disabled') throw new HttpError('ACCOUNT_DISABLED', '账号已停用');
  return { repo: deps.repo, clock: deps.clock, userId: uid };
}

let current: Deps | null = null;
/** 测试 / 本地 mock 注入依赖。 */
export function setDeps(d: Deps | null): void {
  current = d;
}
/**
 * 取依赖：测试 / 本地 mock 用 setDeps 注入；否则按请求构造 Supabase 实现
 * （用户客户端受 RLS，service 客户端只读配置表）。不传 req 时只能用不需要用户身份的方法（如 /config/public）。
 */
export function getDeps(req?: Request): Deps {
  if (current) return current;
  try {
    const svc = getServiceClient();
    return {
      repo: new SupabaseRepo(req ? getUserClient(req) : null, svc),
      clock: systemClock,
      tokens: supabaseTokenVerifier(svc),
      // TODO(L1): 换成 src/server/http/rate-limit.ts 的 rateLimit（L1 交付前不限流放行）。
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    };
  } catch {
    throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  }
}
export { systemClock };
