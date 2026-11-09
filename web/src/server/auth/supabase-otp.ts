import 'server-only';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import { MSG } from './policy';
import type { OtpPort, OtpVerified } from './types';

interface AuthClient {
  auth: {
    signInWithOtp(args: {
      email: string;
      options: { shouldCreateUser: boolean };
    }): Promise<{ error: { message: string } | null }>;
    verifyOtp(args: { email: string; token: string; type: 'email' }): Promise<{
      data: {
        user: { id: string } | null;
        session: { access_token: string; refresh_token: string; expires_at?: number } | null;
      };
      error: { message: string } | null;
    }>;
  };
}

/**
 * 生产可切换的 Supabase OTP。signInWithOtp 会由 Supabase 发信（不经 Resend）。
 * 本任务默认不启用（AUTH_USE_SUPABASE_OTP 未设置），避免外网与真实邮件。
 */
export function createSupabaseOtp(client: AuthClient): OtpPort {
  return {
    async issue(email) {
      const { error } = await client.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: true },
      });
      if (error) throw new HttpError('EMAIL_SEND_FAILED', MSG.sendFailed);
    },
    async verify(email, code): Promise<OtpVerified | null> {
      const { data, error } = await client.auth.verifyOtp({
        email,
        token: code,
        type: 'email',
      });
      if (error || !data.user) return null;
      return {
        userId: data.user.id,
        accessToken: data.session?.access_token,
        refreshToken: data.session?.refresh_token,
        expiresAt: data.session?.expires_at,
      };
    },
  };
}

export function supabaseOtp(env: Env = process.env): OtpPort {
  // verifyOtp 会把用户会话写进这个客户端。和 store 共用单例时，后面的 markVerified
  // 以 authenticated 更新 otp_verify_attempt，该表没有给这个角色授权，接口 500。
  return createSupabaseOtp(getServiceClient({ ...env }));
}
