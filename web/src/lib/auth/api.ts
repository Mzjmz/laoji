/** FE-2 调用层：只封装 openapi 2.2.0 的 auth / profile / config 接口，错误统一抛 ApiError（FE-A client）。 */
import { request } from '@/lib/api/client';
import type { components, operations } from '@/api/generated/schema';
import { normalizeEmail } from './email';
import { clearAccessToken, setAccessToken } from '@/lib/api/session';

export type Session = components['schemas']['Session'];

type S = components['schemas'];
type JsonOf<O extends keyof operations, C extends number> =
  operations[O]['responses'] extends Record<C, { content: { 'application/json': infer T } }>
    ? T
    : never;

export type PublicConfig = JsonOf<'getPublicConfig', 200>;
export type VerifyResult = JsonOf<'verifyOtp', 200>;
export type Profile = S['Profile'];
export type RoleKey = S['RoleKey'];
export type Space = S['Space'];

export const getPublicConfig = () => request<PublicConfig>('get', '/config/public');

export const sendOtp = (email: string, agreedTermsVersion: string) =>
  request<void>('post', '/auth/otp', {
    body: { email: normalizeEmail(email), agreed_terms_version: agreedTermsVersion },
  });

export async function verifyOtp(
  email: string,
  code: string,
  agreedTermsVersion: string,
): Promise<VerifyResult> {
  const r = await request<VerifyResult>('post', '/auth/verify', {
    body: {
      email: normalizeEmail(email),
      code: code.trim(),
      agreed_terms_version: agreedTermsVersion,
    },
  });
  setAccessToken(r.session.access_token);
  return r;
}

/** 用 httpOnly cookie 换新的 access token（请求体省略）；失败返回 null，由调用方回 P01。 */
export async function refreshSession(): Promise<Session | null> {
  try {
    const s = await request<Session>('post', '/auth/refresh', { noRefresh: true });
    setAccessToken(s.access_token);
    return s;
  } catch {
    clearAccessToken();
    return null;
  }
}

export async function logout() {
  try {
    await request<void>('post', '/auth/logout');
  } finally {
    clearAccessToken();
  }
}

export const getMe = () => request<Profile>('get', '/me');
export const completeOnboarding = (roles: RoleKey[]) =>
  request<Space[]>('post', '/me/onboarding', { body: { roles } });
