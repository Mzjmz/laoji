import 'server-only';
import { getServiceClient, type Env } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
import {
  DEFAULT_EMAIL_DAILY,
  DEFAULT_IP_HOURLY,
  IP_WINDOW_MS,
  MAX_FAIL,
  MSG,
  VERIFY_IP_LIMIT,
} from './policy';
import type { Attempt, AuthStore, ProfileRec, QuotaKey, SendLog } from './types';

type Row = Record<string, unknown>;

interface PgError {
  message: string;
}
interface PgResult<T> {
  data: T;
  error: PgError | null;
}
interface Query extends PromiseLike<PgResult<Row[] | null>> {
  select(columns: string): Query;
  insert(values: Row): Query;
  update(values: Row): Query;
  eq(column: string, value: unknown): Query;
  is(column: string, value: null): Query;
  gte(column: string, value: string): Query;
  order(column: string, options: { ascending: boolean }): Query;
  limit(count: number): Query;
  maybeSingle(): PromiseLike<PgResult<Row | null>>;
}
export interface AuthDb {
  from(table: string): Query;
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: PgError | null }>;
}

function fail(op: string): never {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op }));
  throw new HttpError('INTERNAL_ERROR', MSG.unavailable);
}

async function many(q: Query, op: string): Promise<Row[]> {
  const { data, error } = await q;
  if (error) fail(op);
  return data ?? [];
}
async function one(q: Query, op: string): Promise<Row | null> {
  const { data, error } = await q.maybeSingle();
  if (error) fail(op);
  return data;
}
async function write(q: Query, op: string): Promise<void> {
  const { error } = await q;
  if (error) fail(op);
}

function str(row: Row, key: string): string | null {
  const v = row[key];
  return typeof v === 'string' ? v : null;
}
function num(row: Row, key: string): number | null {
  const v = row[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function sendLog(row: Row, op: string): SendLog {
  const email = str(row, 'email');
  const createdAt = str(row, 'created_at');
  const success = row.success;
  const ip = row.ip;
  if (!email || !createdAt || typeof success !== 'boolean') fail(op);
  if (ip !== null && typeof ip !== 'string') fail(op);
  return { email, createdAt, success, ip };
}

function attemptOf(row: Row, op: string): Attempt {
  const email = str(row, 'email');
  const codeIssuedAt = str(row, 'code_issued_at');
  const failCount = num(row, 'fail_count');
  if (!email || !codeIssuedAt || failCount === null) fail(op);
  const invalidatedAt = row.invalidated_at;
  const verifiedAt = row.verified_at;
  if (invalidatedAt !== null && typeof invalidatedAt !== 'string') fail(op);
  if (verifiedAt !== null && typeof verifiedAt !== 'string') fail(op);
  return {
    email,
    codeIssuedAt,
    failCount,
    invalidatedAt: invalidatedAt as string | null,
    verifiedAt: verifiedAt as string | null,
  };
}

function rpcRow(data: unknown): { ok?: unknown; retry_after?: unknown } | undefined {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object') return undefined;
  return raw as { ok?: unknown; retry_after?: unknown };
}

/**
 * 0008 固定窗口，一次调用既计数又判定。失败即 500，不退回进程内 HitWindow。
 * 窗口与 IP_WINDOW_MS 相同（3600 秒）。产品裁定不做滑动窗。
 */
async function consumeVerifyIp(
  db: AuthDb,
  ipKey: string,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  let data: unknown;
  let error: PgError | null;
  try {
    const out = await db.rpc('rate_limit_hit', {
      p_key: `otp_verify_ip:${ipKey}`,
      p_limit: VERIFY_IP_LIMIT,
      p_window_sec: IP_WINDOW_MS / 1000,
    });
    data = out.data;
    error = out.error;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail('verify_ip_rate_limit');
  }
  const row = rpcRow(data);
  const ok = row?.ok;
  const retryAfter = row?.retry_after;
  if (error || typeof ok !== 'boolean' || typeof retryAfter !== 'number')
    fail('verify_ip_rate_limit');
  if (ok) return { ok: true };
  return { ok: false, retryAfterSec: Math.max(1, retryAfter) };
}

/** service_role 适配器。查询都带 email、ip、key 或时间下界；更新都带 email 或 id。 */
export function createSupabaseAuthStore(db: AuthDb): AuthStore {
  return {
    async termsVersion() {
      const row = await one(
        db.from('public_config').select('value').eq('key', 'terms_version'),
        'terms',
      );
      const value = row ? row.value : null;
      if (typeof value !== 'string' || !value) fail('terms');
      return value;
    },
    async quota(key: QuotaKey) {
      const row = await one(
        db.from('quota_config').select('default_value').eq('key', key).is('user_id', null),
        'quota',
      );
      const value = row ? num(row, 'default_value') : null;
      if (value === null)
        return key === 'otp_email_daily' ? DEFAULT_EMAIL_DAILY : DEFAULT_IP_HOURLY;
      return value;
    },
    async whitelisted(email) {
      const row = await one(
        db.from('invite_whitelist').select('email').eq('email', email),
        'whitelist',
      );
      return row !== null;
    },
    async profileByEmail(email) {
      const row = await one(
        db
          .from('profile')
          .select('id,email,status,onboarded,agreed_terms_version,agreed_at')
          .eq('email', email),
        'profile_read',
      );
      if (!row) return null;
      const id = str(row, 'id');
      const mail = str(row, 'email');
      const status = str(row, 'status');
      const agreedAt = str(row, 'agreed_at');
      const agreedTermsVersion = str(row, 'agreed_terms_version');
      if (!id || !mail || !agreedAt || !agreedTermsVersion) fail('profile_read');
      if (status !== 'active' && status !== 'disabled') fail('profile_read');
      if (typeof row.onboarded !== 'boolean') fail('profile_read');
      const profile: ProfileRec = {
        id,
        email: mail,
        status,
        onboarded: row.onboarded,
        agreedTermsVersion,
        agreedAt,
      };
      return profile;
    },
    async insertProfile(row) {
      await write(
        db.from('profile').insert({
          id: row.id,
          email: row.email,
          status: 'active',
          onboarded: false,
          agreed_terms_version: row.agreedTermsVersion,
          agreed_at: row.agreedAt,
          last_login_at: row.lastLoginAt,
        }),
        'profile_insert',
      );
    },
    async touchLogin(userId, at) {
      await write(db.from('profile').update({ last_login_at: at }).eq('id', userId), 'login_touch');
    },
    async sendsByEmail(email, sinceIso) {
      const list = await many(
        db
          .from('otp_send_log')
          .select('email,ip,success,created_at')
          .eq('email', email)
          .gte('created_at', sinceIso),
        'send_log_read',
      );
      return list.map((row) => sendLog(row, 'send_log_read'));
    },
    async sendsByIp(ip, sinceIso) {
      const base = db
        .from('otp_send_log')
        .select('email,ip,success,created_at')
        .gte('created_at', sinceIso);
      const q = ip === null ? base.is('ip', null) : base.eq('ip', ip);
      const list = await many(q, 'send_log_read');
      return list.map((row) => sendLog(row, 'send_log_read'));
    },
    async addSendLog(row) {
      await write(
        db.from('otp_send_log').insert({
          email: row.email,
          ip: row.ip,
          success: row.success,
          created_at: row.createdAt,
        }),
        'send_log_insert',
      );
    },
    async latestAttempt(email) {
      const row = await one(
        db
          .from('otp_verify_attempt')
          .select('email,code_issued_at,fail_count,invalidated_at,verified_at')
          .eq('email', email)
          .order('code_issued_at', { ascending: false })
          .limit(1),
        'attempt_read',
      );
      return row ? attemptOf(row, 'attempt_read') : null;
    },
    async invalidateOpen(email, at) {
      await write(
        db
          .from('otp_verify_attempt')
          .update({ invalidated_at: at, updated_at: at })
          .eq('email', email)
          .is('invalidated_at', null)
          .is('verified_at', null),
        'attempt_invalidate',
      );
    },
    async addAttempt(email, codeIssuedAt) {
      await write(
        db.from('otp_verify_attempt').insert({
          email,
          code_issued_at: codeIssuedAt,
          fail_count: 0,
        }),
        'attempt_insert',
      );
    },
    async recordFailure(email, codeIssuedAt, at) {
      const row = await one(
        db
          .from('otp_verify_attempt')
          .select('email,code_issued_at,fail_count,invalidated_at,verified_at')
          .eq('email', email)
          .eq('code_issued_at', codeIssuedAt),
        'attempt_fail',
      );
      if (!row) fail('attempt_fail');
      const current = attemptOf(row, 'attempt_fail');
      const failCount = current.failCount + 1;
      const invalidatedAt = failCount >= MAX_FAIL ? at : null;
      await write(
        db
          .from('otp_verify_attempt')
          .update({ fail_count: failCount, invalidated_at: invalidatedAt, updated_at: at })
          .eq('email', email)
          .eq('code_issued_at', codeIssuedAt),
        'attempt_fail',
      );
      return { ...current, failCount, invalidatedAt };
    },
    async markVerified(email, codeIssuedAt, at) {
      await write(
        db
          .from('otp_verify_attempt')
          .update({ verified_at: at, updated_at: at })
          .eq('email', email)
          .eq('code_issued_at', codeIssuedAt),
        'attempt_verify',
      );
    },
    async verifyHits(ipKey, sinceMs) {
      const hit = await consumeVerifyIp(db, ipKey);
      if (hit.ok) return { count: 0, oldestMs: null };
      // 服务层用 oldest + IP_WINDOW_MS 换算 Retry-After，这里把它对齐成 RPC 的 retry_after。
      return { count: VERIFY_IP_LIMIT, oldestMs: sinceMs + hit.retryAfterSec * 1000 };
    },
    async addVerifyHit() {
      // 这一次已由 verifyHits 里的 rate_limit_hit 计入。再调一次会把同一次校验算成两次。
    },
  };
}

export function supabaseAuthStore(env: Env = process.env): AuthStore {
  return createSupabaseAuthStore(getServiceClient(env) as unknown as AuthDb);
}
