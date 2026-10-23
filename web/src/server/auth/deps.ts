import 'server-only';
import type { Env } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import { systemClock } from '@/server/kb/clock';
import { createMemoryStore, createMockMailer, createMockOtp } from './memory';
import { createSessionPort } from './session';
import { supabaseAuthStore } from './supabase-store';
import { supabaseOtp } from './supabase-otp';
import type { AuthDeps } from './types';

let current: AuthDeps | null = null;
let cached: AuthDeps | null = null;

export function setAuthDeps(deps: AuthDeps | null): void {
  current = deps;
  if (!deps) cached = null;
}

export function getAuthDeps(): AuthDeps {
  if (current) return current;
  cached ??= buildDefault(process.env);
  return cached;
}

/** APP_ENV 白名单：只有这两个值（区分大小写）算非生产。 */
const NON_PRODUCTION_APP_ENVS: ReadonlySet<string> = new Set(['staging', 'dev']);

/**
 * 生产判定（默认安全）：VERCEL_ENV==='production' 始终算生产；
 * 否则 APP_ENV 正好是 'staging' 或 'dev' 才算非生产，没设、空串或未知值一律按生产处理。
 * NODE_ENV 不参与判断（Vercel preview 上也是 production）。
 */
export function isProductionEnv(env: Env): boolean {
  if (env.VERCEL_ENV === 'production') return true;
  const appEnv = env.APP_ENV;
  return !(typeof appEnv === 'string' && NON_PRODUCTION_APP_ENVS.has(appEnv));
}

/**
 * 生产且不能走 Supabase OTP 时抛 INTERNAL_ERROR，禁止回退 mock。
 * 开发、测试、preview 未设 AUTH_USE_SUPABASE_OTP=true（或未配库）时返回 mock。
 */
export function selectOtpKind(env: Env): 'supabase' | 'mock' {
  const hasDb = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const flagged = env.AUTH_USE_SUPABASE_OTP === 'true';
  if (isProductionEnv(env) && (!flagged || !hasDb)) {
    console.error(
      JSON.stringify({
        code: 'INTERNAL_ERROR',
        op: 'auth_deps',
        reason: 'production_mock_otp_refused',
      }),
    );
    throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
  }
  return flagged && hasDb ? 'supabase' : 'mock';
}

/** 有 service_role 配置时走库；发信默认 mock。AUTH_USE_SUPABASE_OTP=true 才调用 signInWithOtp。 */
export function buildDefault(env: Env): AuthDeps {
  const kind = selectOtpKind(env);
  const clock = systemClock;
  const hasDb = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const store = hasDb ? supabaseAuthStore(env) : createMemoryStore();
  const otp = kind === 'supabase' ? supabaseOtp(env) : createMockOtp(createMockMailer());
  return { store, otp, sessions: createSessionPort({ clock, env }), clock };
}
