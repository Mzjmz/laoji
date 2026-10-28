import 'server-only';
import { isNonProdAppEnv, type Env } from '@/server/testConfig/env';

/**
 * 生产启动必填。缺失或只含空白则拒绝启动。
 * 错误只拼接这些名字，不读取对应的值。
 */
export const REQUIRED_ENV_NAMES = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
] as const;

export type RequiredEnvName = (typeof REQUIRED_ENV_NAMES)[number];

/**
 * 生产启动必须恰好等于期望值。比较用 ===，不 trim。
 * 报错只拼接变量名和这里的期望值，不读取环境里的实际值。
 */
export const REQUIRED_ENV_EQUALS = [
  ['AUTH_USE_SUPABASE_OTP', 'true'],
  ['PREP_REPO', 'supabase'],
  ['PPT_REPO', 'supabase'],
] as const;

const MISSING_PREFIX = 'Missing required environment variables: ';
const EQUALS_PREFIX = 'Environment variables must equal: ';

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

/** 缺失或空白的必填变量名，顺序与 REQUIRED_ENV_NAMES 一致。 */
export function missingRequiredEnv(env: Env): RequiredEnvName[] {
  return REQUIRED_ENV_NAMES.filter((name) => blank(env[name]));
}

/** 不等于期望值的「变量名=期望值」，顺序与 REQUIRED_ENV_EQUALS 一致。不含实际值。 */
function mismatchedRequiredEnv(env: Env): string[] {
  const lines: string[] = [];
  for (const [name, expected] of REQUIRED_ENV_EQUALS) {
    if (env[name] !== expected) lines.push(`${name}=${expected}`);
  }
  return lines;
}

/**
 * 生产（!isNonProdAppEnv）缺任一必填变量，或必须等于的变量不是期望值，则抛错。
 * 缺失部分只含变量名。必须等于的部分只含变量名和期望值。
 * APP_ENV 为 staging 或 dev，且 VERCEL_ENV 不是 production 时直接返回。
 */
export function assertRequiredEnv(env: Env = process.env): void {
  if (isNonProdAppEnv(env)) return;
  const parts: string[] = [];
  const missing = missingRequiredEnv(env);
  if (missing.length > 0) parts.push(MISSING_PREFIX + missing.join(', '));
  const mismatched = mismatchedRequiredEnv(env);
  if (mismatched.length > 0) parts.push(EQUALS_PREFIX + mismatched.join(', '));
  if (parts.length > 0) throw new Error(parts.join('; '));
}
