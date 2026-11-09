import 'server-only';
import { TERMS_VERSION } from '@/lib/terms';
import { DEFAULT_EMAIL_DAILY, DEFAULT_IP_HOURLY, MAX_FAIL } from './policy';
import { HitWindow } from './hits';
import type {
  Attempt,
  AuthStore,
  Mailer,
  OtpPort,
  OtpVerified,
  ProfileRec,
  QuotaKey,
  SendLog,
} from './types';

export interface MemoryInit {
  whitelist?: string[];
  profiles?: ProfileRec[];
  termsVersion?: string;
  quotas?: Partial<Record<QuotaKey, number>>;
}

/** 单测与无 Supabase 环境的默认存储。不访问网络。 */
export function createMemoryStore(init: MemoryInit = {}): AuthStore {
  const terms = init.termsVersion ?? TERMS_VERSION;
  const quotas: Record<QuotaKey, number> = {
    otp_email_daily: init.quotas?.otp_email_daily ?? DEFAULT_EMAIL_DAILY,
    otp_ip_hourly: init.quotas?.otp_ip_hourly ?? DEFAULT_IP_HOURLY,
  };
  const whitelist = new Set((init.whitelist ?? []).map((e) => e.toLowerCase()));
  const profiles = new Map<string, ProfileRec>();
  for (const p of init.profiles ?? []) profiles.set(p.email.toLowerCase(), { ...p });
  const sends: SendLog[] = [];
  const attempts: Attempt[] = [];
  const hits = new HitWindow();
  const lastLogin = new Map<string, string>();

  const since = (rows: SendLog[], iso: string) => rows.filter((r) => r.createdAt >= iso);

  return {
    async termsVersion() {
      return terms;
    },
    async quota(key) {
      return quotas[key];
    },
    async whitelisted(email) {
      return whitelist.has(email);
    },
    async profileByEmail(email) {
      return profiles.get(email) ?? null;
    },
    async insertProfile(row) {
      if (profiles.has(row.email)) throw new Error('profile exists');
      profiles.set(row.email, {
        id: row.id,
        email: row.email,
        status: row.status,
        onboarded: row.onboarded,
        agreedTermsVersion: row.agreedTermsVersion,
        agreedAt: row.agreedAt,
      });
      lastLogin.set(row.id, row.lastLoginAt);
    },
    async touchLogin(userId, at) {
      lastLogin.set(userId, at);
    },
    async sendsByEmail(email, sinceIso) {
      return since(
        sends.filter((r) => r.email === email),
        sinceIso,
      );
    },
    async sendsByIp(ip, sinceIso) {
      return since(
        sends.filter((r) => r.ip === ip),
        sinceIso,
      );
    },
    async addSendLog(row) {
      sends.push({ ...row });
    },
    async latestAttempt(email) {
      const rows = attempts.filter((a) => a.email === email);
      if (rows.length === 0) return null;
      return { ...rows.reduce((a, b) => (a.codeIssuedAt > b.codeIssuedAt ? a : b)) };
    },
    async invalidateOpen(email, at) {
      for (const a of attempts) {
        if (a.email === email && !a.invalidatedAt && !a.verifiedAt) a.invalidatedAt = at;
      }
    },
    async addAttempt(email, codeIssuedAt) {
      if (attempts.some((a) => a.email === email && a.codeIssuedAt === codeIssuedAt)) {
        throw new Error('duplicate otp attempt');
      }
      attempts.push({
        email,
        codeIssuedAt,
        failCount: 0,
        invalidatedAt: null,
        verifiedAt: null,
      });
    },
    async recordFailure(email, codeIssuedAt, at) {
      const row = attempts.find((a) => a.email === email && a.codeIssuedAt === codeIssuedAt);
      if (!row || row.invalidatedAt) throw new Error('attempt missing');
      row.failCount += 1;
      if (row.failCount >= MAX_FAIL) row.invalidatedAt = at;
      return { ...row };
    },
    async markVerified(email, codeIssuedAt, at) {
      const row = attempts.find((a) => a.email === email && a.codeIssuedAt === codeIssuedAt);
      if (!row) throw new Error('attempt missing');
      row.verifiedAt = at;
    },
    async verifyHits(ipKey, sinceMs) {
      return hits.count(ipKey, sinceMs);
    },
    async addVerifyHit(ipKey, atMs) {
      hits.add(ipKey, atMs);
    },
  };
}

/** 记录已发验证码；测试可把 fail 设为 true 覆盖 EMAIL_SEND_FAILED。 */
export function createMockMailer(): Mailer & {
  sent: { email: string; code: string }[];
  fail: boolean;
} {
  const sent: { email: string; code: string }[] = [];
  return {
    sent,
    fail: false,
    async send(email, code) {
      if (this.fail) throw new Error('mail down');
      sent.push({ email, code });
    },
  };
}

function sixDigits(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return n.toString().padStart(6, '0');
}

function sameCode(a: string, b: string): boolean {
  const ae = new TextEncoder().encode(a);
  const be = new TextEncoder().encode(b);
  if (ae.length !== be.length) return false;
  let diff = 0;
  for (let i = 0; i < ae.length; i++) diff |= ae[i] ^ be[i];
  return diff === 0;
}

/** 默认发码实现：本地 6 位码 + 注入的 mailer。不调用 Supabase，不发真实邮件。 */
export function createMockOtp(mailer: Mailer): OtpPort {
  const codes = new Map<string, string>();
  const users = new Map<string, string>();
  return {
    async issue(email) {
      const code = sixDigits();
      await mailer.send(email, code);
      codes.set(email, code);
    },
    async verify(email, code): Promise<OtpVerified | null> {
      const expected = codes.get(email);
      if (!expected || !sameCode(expected, code)) return null;
      let userId = users.get(email);
      if (!userId) {
        userId = crypto.randomUUID();
        users.set(email, userId);
      }
      return { userId };
    },
  };
}
