import type { Clock } from '@/server/kb/clock';
import type { EventSink } from '@/server/kb/services/events';

/** 发信端口。失败即抛错。实现不得访问外网、不得接 Resend。 */
export interface Mailer {
  send(email: string, code: string): Promise<void>;
}

export interface SendLog {
  email: string;
  ip: string | null;
  success: boolean;
  createdAt: string;
}

export interface Attempt {
  email: string;
  codeIssuedAt: string;
  failCount: number;
  invalidatedAt: string | null;
  verifiedAt: string | null;
}

export interface ProfileRec {
  id: string;
  email: string;
  status: 'active' | 'disabled';
  onboarded: boolean;
  agreedTermsVersion: string;
  agreedAt: string;
}

export type QuotaKey = 'otp_email_daily' | 'otp_ip_hourly';

/**
 * 白名单、频控日志、验证码尝试、profile。
 * 每条读都带 email / ip / key，每条写都带 email 或 user id，禁止全表更新。
 */
export interface AuthStore {
  termsVersion(): Promise<string>;
  quota(key: QuotaKey): Promise<number>;
  whitelisted(email: string): Promise<boolean>;
  profileByEmail(email: string): Promise<ProfileRec | null>;
  insertProfile(row: ProfileRec & { lastLoginAt: string }): Promise<void>;
  touchLogin(userId: string, at: string): Promise<void>;
  sendsByEmail(email: string, sinceIso: string): Promise<SendLog[]>;
  sendsByIp(ip: string | null, sinceIso: string): Promise<SendLog[]>;
  addSendLog(row: SendLog): Promise<void>;
  latestAttempt(email: string): Promise<Attempt | null>;
  invalidateOpen(email: string, at: string): Promise<void>;
  addAttempt(email: string, codeIssuedAt: string): Promise<void>;
  recordFailure(email: string, codeIssuedAt: string, at: string): Promise<Attempt>;
  markVerified(email: string, codeIssuedAt: string, at: string): Promise<void>;
  /**
   * 校验 IP 计数。内存店是进程内滑动窗口。
   * Supabase 店在 verifyHits 里调用 0008 rate_limit_hit（key otp_verify_ip:<ip>，固定 3600 秒），
   * 多实例共享。未超限时 count 为 0；超限时 count 达到上限，oldestMs 用来换算 Retry-After。
   * otp_verify_attempt 没有 IP 列，不另加迁移。Supabase 店的 addVerifyHit 不再计数。
   */
  verifyHits(ipKey: string, sinceMs: number): Promise<{ count: number; oldestMs: number | null }>;
  addVerifyHit(ipKey: string, atMs: number): Promise<void>;
}

export interface OtpVerified {
  userId: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
}

/** 下发与核对验证码。过期和作废由领域层判断，这里只回答「码是否匹配」。 */
export interface OtpPort {
  issue(email: string): Promise<void>;
  verify(email: string, code: string): Promise<OtpVerified | null>;
}

export interface SessionBundle {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
  email: string;
}

export interface Written {
  cookies: string[];
  headers: Record<string, string>;
}

export interface SessionPort {
  issue(user: { userId: string; email: string }): SessionBundle;
  adopt(session: SessionBundle): SessionBundle;
  write(req: Request, session: SessionBundle): Promise<Written>;
  refresh(
    req: Request,
    refreshTokenFromBody: string | undefined,
  ): Promise<{ session: SessionBundle; written: Written } | null>;
  logout(req: Request): Promise<Written>;
}

export interface AuthDeps {
  store: AuthStore;
  otp: OtpPort;
  sessions: SessionPort;
  clock: Clock;
  /** 发码埋点。没有库时为 null，sendOtp 跳过写入。 */
  events: EventSink | null;
}
