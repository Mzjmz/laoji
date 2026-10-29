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
const FORBIDDEN_PREFIX = 'Forbidden in production: ';

/** 比较用 ===，不 trim、不改大小写。错误里不出现这些取值。 */
const FORBIDDEN_LLM_PROVIDERS = new Set(['bridge', 'mock']);
const FORBIDDEN_EMBEDDING_PROVIDERS = new Set(['mock', 'deepseek', 'bridge']);

/**
 * 所选提供方缺密钥时要报的变量名。
 * xai 的 XAI_API_KEY 仍由 providerFromEnv 在网关加载时检查，这里不报第二次。
 */
const PROVIDER_API_KEY: Record<string, string> = {
  openai: 'OPENAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
};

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

/** 生产禁止出现的变量名。只返回名字，不拼接实际值。空串 LLM_BRIDGE_URL 不算已设置。 */
function forbiddenProductionEnv(env: Env): string[] {
  const names: string[] = [];
  const llm = env['LLM_PROVIDER'];
  if (llm !== undefined && FORBIDDEN_LLM_PROVIDERS.has(llm)) names.push('LLM_PROVIDER');
  const embedding = env['EMBEDDING_PROVIDER'];
  if (embedding !== undefined && FORBIDDEN_EMBEDDING_PROVIDERS.has(embedding)) {
    names.push('EMBEDDING_PROVIDER');
  }
  const bridgeUrl = env['LLM_BRIDGE_URL'];
  if (typeof bridgeUrl === 'string' && bridgeUrl.length > 0) names.push('LLM_BRIDGE_URL');
  if (env['LLM_MODE'] === 'mock') names.push('LLM_MODE');
  return names;
}

/** 接在 Q32-05 之后。生产出现非空 LLM_BRIDGE_TOKEN。空串不算。只返回名字。 */
function forbiddenBridgeToken(env: Env): string[] {
  const token = env['LLM_BRIDGE_TOKEN'];
  if (typeof token === 'string' && token.length > 0) return ['LLM_BRIDGE_TOKEN'];
  return [];
}

/** 非生产且 LLM_PROVIDER 恰好为 bridge 时，令牌缺失或只含空白。只返回名字。 */
function missingBridgeToken(env: Env): string[] {
  if (env['LLM_PROVIDER'] !== 'bridge') return [];
  if (blank(env['LLM_BRIDGE_TOKEN'])) return ['LLM_BRIDGE_TOKEN'];
  return [];
}

/** 所选 openai / deepseek 缺密钥时的变量名。同一密钥只出现一次。未选择的提供方不报。 */
function missingProviderApiKeys(env: Env): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const slot of ['LLM_PROVIDER', 'EMBEDDING_PROVIDER'] as const) {
    const provider = env[slot];
    if (provider === undefined) continue;
    const keyName = PROVIDER_API_KEY[provider];
    if (keyName === undefined || seen.has(keyName)) continue;
    if (blank(env[keyName])) {
      seen.add(keyName);
      names.push(keyName);
    }
  }
  return names;
}

/**
 * 生产（!isNonProdAppEnv）缺任一必填变量，或必须等于的变量不是期望值，则抛错。
 * 另外拒绝 bridge/mock 对话、mock/deepseek/bridge 向量、非空 LLM_BRIDGE_URL、LLM_MODE=mock，
 * 以及所选 openai/deepseek 缺对应 API key。xai 密钥不在这里重复报。
 * 这些检查之后，非空 LLM_BRIDGE_TOKEN 也拒绝启动。
 * 缺失和禁止部分只含变量名。必须等于的部分只含变量名和期望值。
 * APP_ENV 为 staging 或 dev，且 VERCEL_ENV 不是 production 时：LLM_PROVIDER 恰好为 bridge
 * 则 LLM_BRIDGE_TOKEN 缺失或只含空白会抛错，只含变量名；其余非生产情况直接返回。
 */
export function assertRequiredEnv(env: Env = process.env): void {
  if (isNonProdAppEnv(env)) {
    const bridge = missingBridgeToken(env);
    if (bridge.length > 0) throw new Error(MISSING_PREFIX + bridge.join(', '));
    return;
  }
  const parts: string[] = [];
  const missing = [...missingRequiredEnv(env), ...missingProviderApiKeys(env)];
  if (missing.length > 0) parts.push(MISSING_PREFIX + missing.join(', '));
  const mismatched = mismatchedRequiredEnv(env);
  if (mismatched.length > 0) parts.push(EQUALS_PREFIX + mismatched.join(', '));
  const forbidden = [...forbiddenProductionEnv(env), ...forbiddenBridgeToken(env)];
  if (forbidden.length > 0) parts.push(FORBIDDEN_PREFIX + forbidden.join(', '));
  if (parts.length > 0) throw new Error(parts.join('; '));
}
