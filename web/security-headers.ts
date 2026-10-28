/**
 * 安全响应头。CSP 按产品原文，不另加 unsafe-* 或 nonce。
 * 字体在同源 /fonts，接口默认同源 /api/v1，Supabase 只在服务端调用；
 * 头像 <img> 用 SUPABASE_URL 的 origin。
 */
export type HeaderEnv = {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  NEXT_PUBLIC_API_MOCKING?: string;
  SUPABASE_URL?: string;
};

export type SecurityHeader = { key: string; value: string };

export type SecurityHeaderRule = { source: '/:path*'; headers: SecurityHeader[] };

const API_MOCKING_ERROR = '生产环境禁止开启 NEXT_PUBLIC_API_MOCKING';

/** 与 TEST_HOOKS 一样：VERCEL_ENV=production 且开关打开时，加载 next.config 即失败。 */
export function assertApiMockingOffInProduction(env: HeaderEnv = process.env): void {
  if (env.VERCEL_ENV === 'production' && env.NEXT_PUBLIC_API_MOCKING === 'enabled') {
    throw new Error(API_MOCKING_ERROR);
  }
}

/** 只取 http(s) origin。路径、查询和非法值不进 img-src。 */
export function supabaseImgOrigin(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(env: HeaderEnv = process.env): string {
  const script =
    env.NODE_ENV === 'development'
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
      : "script-src 'self' 'unsafe-inline'";
  const img = ["'self'", 'data:', 'blob:'];
  const origin = supabaseImgOrigin(env.SUPABASE_URL);
  if (origin) img.push(origin);
  return [
    "default-src 'self'",
    script,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${img.join(' ')}`,
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** Next headers()：全部路由。HSTS 只在 VERCEL_ENV=production。 */
export function headers(env: HeaderEnv = process.env): SecurityHeaderRule[] {
  const list: SecurityHeader[] = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ];
  if (env.VERCEL_ENV === 'production') {
    list.push({ key: 'Strict-Transport-Security', value: 'max-age=31536000' });
  }
  list.push({ key: 'Content-Security-Policy', value: contentSecurityPolicy(env) });
  return [{ source: '/:path*', headers: list }];
}
