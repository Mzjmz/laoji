import 'server-only';
import { isNonProdAppEnv, type Env } from '@/server/testConfig/env';

/**
 * 生产启动必填。缺失或只含空白则拒绝启动。
 * 错误只拼接这些名字，不读取对应的值。
 */
export const REQUIRED_ENV_NAMES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
] as const;

export type RequiredEnvName = (typeof REQUIRED_ENV_NAMES)[number];

const MISSING_PREFIX = 'Missing required environment variables: ';

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

/** 缺失或空白的必填变量名，顺序与 REQUIRED_ENV_NAMES 一致。 */
export function missingRequiredEnv(env: Env): RequiredEnvName[] {
  return REQUIRED_ENV_NAMES.filter((name) => blank(env[name]));
}

/**
 * 生产（!isNonProdAppEnv）缺任一必填变量则抛错。消息只含变量名。
 * APP_ENV 为 staging 或 dev，且 VERCEL_ENV 不是 production 时直接返回。
 */
export function assertRequiredEnv(env: Env = process.env): void {
  if (isNonProdAppEnv(env)) return;
  const missing = missingRequiredEnv(env);
  if (missing.length === 0) return;
  throw new Error(MISSING_PREFIX + missing.join(', '));
}
