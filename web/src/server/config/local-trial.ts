import 'server-only';
import type { Env } from '@/server/testConfig/env';

/**
 * 本机试用。三个条件同时成立才为 true。只返回布尔，不把 env 值传到前端。
 * APP_ENV 恰好为 dev，VERCEL_ENV 不是 production，SUPABASE_URL 的 origin 恰好是本机 55321。
 */
export function isLocalTrial(env: Env): boolean {
  if (env.APP_ENV !== 'dev' || env.VERCEL_ENV === 'production') return false;
  let origin = '';
  try {
    origin = new URL(env.SUPABASE_URL ?? '').origin;
  } catch {
    return false;
  }
  return origin === 'http://127.0.0.1:55321' || origin === 'http://localhost:55321';
}

/**
 * 本机试用且对话走 bridge。比较用 ===，不 trim、不改大小写。只返回布尔。
 * fixture 把 LLM_PROVIDER 设为 xai，这里为 false。
 */
export function isTrialBridge(env: Env): boolean {
  return isLocalTrial(env) && env.LLM_PROVIDER === 'bridge';
}
