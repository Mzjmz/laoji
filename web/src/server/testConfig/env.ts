import { timingSafeEqual, createHash } from 'node:crypto';
export type Env = Record<string, string | undefined>;
/** prod 判定：APP_ENV=production 或 VERCEL_ENV=production。 */
export function isProd(env: Env): boolean {
  return env['APP_ENV'] === 'production' || env['VERCEL_ENV'] === 'production';
}
/**
 * 非生产白名单：APP_ENV 恰好为 staging 或 dev，且 VERCEL_ENV 不是 production。
 * 其余一律按生产处理（未设置、拼错、prod、production、Staging 等）。
 */
export function isNonProdAppEnv(env: Env = process.env): boolean {
  const app = env['APP_ENV'];
  return (app === 'staging' || app === 'dev') && env['VERCEL_ENV'] !== 'production';
}
/** 测试钩子总开关：TEST_HOOKS_ENABLED=true 且 isNonProdAppEnv（白名单）。读写两侧都用它。 */
export function testHooksActive(env: Env = process.env): boolean {
  return env['TEST_HOOKS_ENABLED'] === 'true' && isNonProdAppEnv(env);
}
/** 常数时间比较（先做 sha256 定长，避免长度泄露）；未配置 secret 一律不通过。 */
export function secretMatches(
  given: string | null | undefined,
  expected: string | undefined,
): boolean {
  if (!expected || !given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
export const TEST_HOOKS_SECRET_HEADER = 'x-test-hooks-secret';
