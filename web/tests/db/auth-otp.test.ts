import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { MAX_FAIL, MSG, VERIFY_IP_LIMIT, codeWrong } from '@/server/auth/policy';
import { sendOtp, verifyOtp } from '@/server/auth/service';
import { createSupabaseAuthStore, type AuthDb } from '@/server/auth/supabase-store';
import type { AuthDeps, AuthStore, OtpPort, SessionPort } from '@/server/auth/types';
import { shanghaiDate } from '@/server/kb/clock';
import { gate, serviceClient, type LocalDb } from './local';

/**
 * 真库：createSupabaseAuthStore 的发码日窗、验证失败锁定、邀请白名单、
 * rate_limit_hit 窗口拨回后重新计数，以及 anon 对 otp_* 被拒。
 * 发码走假 OtpPort，不调 GoTrue，不发邮件。
 * 没有本机 URL 时 gate() 跳过。只清理本次写入的邮箱和限流 key。
 */
const opened = gate();
const SH_OFFSET_MS = 8 * 3600 * 1000;
const NOON = Date.parse('2026-10-29T04:00:00.000Z');

const sessions: SessionPort = {
  issue() {
    throw new Error('session unused');
  },
  adopt() {
    throw new Error('session unused');
  },
  async write() {
    throw new Error('session unused');
  },
  async refresh() {
    throw new Error('session unused');
  },
  async logout() {
    throw new Error('session unused');
  },
};

function raise(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

function uniqueEmail(): string {
  return `otp.${crypto.randomUUID()}@example.com`;
}

function uniqueIp(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  const hi = bytes[0] ?? 0;
  const lo = bytes[1] ?? 1;
  return `203.0.${hi}.${(lo % 254) + 1}`;
}

/** 与 sendOtp 的上海日窗同一算法。 */
function dayStartIso(now: Date): string {
  const date = shanghaiDate(now);
  return new Date(Date.parse(`${date}T00:00:00Z`) - SH_OFFSET_MS).toISOString();
}

function storeOf(admin: SupabaseClient): AuthStore {
  return createSupabaseAuthStore(admin as unknown as AuthDb);
}

function manualClock(start: number) {
  let ms = start;
  return {
    now: () => new Date(ms),
    advance(by: number) {
      ms += by;
    },
  };
}

function deps(store: AuthStore, otp: OtpPort, clock: { now(): Date }): AuthDeps {
  return { store, otp, sessions, clock, events: null };
}

function fakeOtp() {
  const counts = { issued: 0, verified: 0 };
  const otp: OtpPort = {
    async issue() {
      counts.issued += 1;
    },
    async verify() {
      counts.verified += 1;
      return null;
    },
  };
  return { otp, counts };
}

async function removeEmail(admin: SupabaseClient, email: string) {
  for (const table of ['otp_send_log', 'otp_verify_attempt', 'invite_whitelist'] as const) {
    const result = await admin.from(table).delete().eq('email', email);
    if (result.error) raise(`cleanup ${table}`, result.error.code);
  }
}

async function removeKey(admin: SupabaseClient, key: string) {
  const result = await admin.from('rate_limit_counter').delete().eq('key', key);
  if (result.error) raise('cleanup rate_limit_counter', result.error.code);
}

async function allow(admin: SupabaseClient, email: string) {
  const result = await admin.from('invite_whitelist').insert({ email });
  if (result.error) raise('whitelist', result.error.code);
}

type DenyOp = { error: { code?: string } | null; data: unknown };

async function denied(
  anon: SupabaseClient,
  admin: SupabaseClient,
  table: 'otp_send_log' | 'otp_verify_attempt',
  id: number | string,
  patch: Record<string, unknown>,
  insert: Record<string, unknown>,
  keep: string,
  value: unknown,
) {
  const read = (await anon.from(table).select('id').eq('id', id)) as DenyOp;
  const updated = (await anon.from(table).update(patch).eq('id', id).select('id')) as DenyOp;
  const removed = (await anon.from(table).delete().eq('id', id).select('id')) as DenyOp;
  const inserted = (await anon.from(table).insert(insert).select('id')) as DenyOp;
  for (const [name, op] of [
    ['select', read],
    ['update', updated],
    ['delete', removed],
    ['insert', inserted],
  ] as const) {
    expect(op.error?.code, `${table} ${name}`).toBe('42501');
    const rows = Array.isArray(op.data) ? op.data : [];
    expect(rows, `${table} ${name}`).toEqual([]);
  }
  const kept = await admin.from(table).select(keep).eq('id', id).single();
  if (kept.error || !kept.data) raise(`kept ${table}`, kept.error?.code);
  const row = kept.data as unknown as Record<string, unknown>;
  expect(row[keep], table).toBe(value);
}

describe('OTP 限额真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;

  it('otp_send_log 按邮箱日窗计数，超限拒绝且不新增行', async () => {
    const admin = serviceClient(db);
    const store = storeOf(admin);
    const email = uniqueEmail();
    const other = uniqueEmail();
    const clock = manualClock(NOON);
    const otp = fakeOtp();
    const otherOtp = fakeOtp();
    try {
      const cap = await store.quota('otp_email_daily');
      expect(cap).toBeGreaterThan(0);
      expect(cap).toBeLessThanOrEqual(30);
      const terms = await store.termsVersion();
      expect(terms.length).toBeGreaterThan(0);
      await allow(admin, email);
      await allow(admin, other);
      const dayStart = dayStartIso(clock.now());
      const outsideAt = new Date(Date.parse(dayStart) - 3_600_000).toISOString();
      const insideAt = new Date(clock.now().getTime() - 120_000).toISOString();
      for (let i = 0; i < cap; i += 1) {
        await store.addSendLog({ email, ip: uniqueIp(), success: true, createdAt: outsideAt });
      }
      expect(await store.sendsByEmail(email, dayStart)).toEqual([]);
      await expect(
        sendOtp(deps(store, otp.otp, clock), { email, terms, ip: uniqueIp() }),
      ).resolves.toBeUndefined();
      expect(otp.counts.issued).toBe(1);
      expect(await store.sendsByEmail(email, dayStart)).toHaveLength(1);

      for (let i = 0; i < cap - 1; i += 1) {
        await store.addSendLog({ email, ip: uniqueIp(), success: true, createdAt: insideAt });
      }
      expect(await store.sendsByEmail(email, dayStart)).toHaveLength(cap);
      clock.advance(61_000);
      await expect(
        sendOtp(deps(store, otp.otp, clock), { email, terms, ip: uniqueIp() }),
      ).rejects.toMatchObject({
        code: 'RATE_LIMITED',
        message: MSG.rate,
        details: { scope: 'email_daily' },
      });
      expect(otp.counts.issued).toBe(1);
      expect(await store.sendsByEmail(email, dayStart)).toHaveLength(cap);

      await expect(
        sendOtp(deps(store, otherOtp.otp, clock), { email: other, terms, ip: uniqueIp() }),
      ).resolves.toBeUndefined();
      expect(otherOtp.counts.issued).toBe(1);
    } finally {
      await removeEmail(admin, email);
      await removeEmail(admin, other);
    }
  }, 60_000);

  it('otp_verify_attempt 错误次数达到上限后锁定', async () => {
    const admin = serviceClient(db);
    const store = storeOf(admin);
    const email = uniqueEmail();
    const ip = uniqueIp();
    const clock = manualClock(NOON);
    const otp = fakeOtp();
    try {
      const terms = await store.termsVersion();
      await store.addAttempt(email, clock.now().toISOString());
      for (let fail = 1; fail < MAX_FAIL; fail += 1) {
        await expect(
          verifyOtp(deps(store, otp.otp, clock), { email, code: '000000', terms, ip }),
        ).rejects.toMatchObject({
          code: 'OTP_INVALID',
          message: codeWrong(MAX_FAIL - fail),
          details: { remaining_attempts: MAX_FAIL - fail },
        });
      }
      expect(otp.counts.verified).toBe(MAX_FAIL - 1);
      await expect(
        verifyOtp(deps(store, otp.otp, clock), { email, code: '000000', terms, ip }),
      ).rejects.toMatchObject({
        code: 'OTP_EXPIRED',
        message: MSG.codeExpired,
        details: { reason: 'invalidated' },
      });
      expect(otp.counts.verified).toBe(MAX_FAIL);
      expect(await store.latestAttempt(email)).toMatchObject({
        email,
        failCount: MAX_FAIL,
        verifiedAt: null,
      });
      expect((await store.latestAttempt(email))?.invalidatedAt).toBeTruthy();
      await expect(
        verifyOtp(deps(store, otp.otp, clock), { email, code: '000000', terms, ip }),
      ).rejects.toMatchObject({
        code: 'OTP_EXPIRED',
        details: { reason: 'invalidated' },
      });
      expect(otp.counts.verified).toBe(MAX_FAIL);
      expect((await store.latestAttempt(email))?.failCount).toBe(MAX_FAIL);
    } finally {
      await removeEmail(admin, email);
      await removeKey(admin, `otp_verify_ip:${ip}`);
    }
  }, 60_000);

  it('invite_whitelist 未命中拒绝并记失败日志，命中后假发码成功', async () => {
    const admin = serviceClient(db);
    const store = storeOf(admin);
    const email = uniqueEmail();
    const clock = manualClock(NOON);
    const otp = fakeOtp();
    try {
      const terms = await store.termsVersion();
      expect(await store.whitelisted(email)).toBe(false);
      await expect(
        sendOtp(deps(store, otp.otp, clock), { email, terms, ip: uniqueIp() }),
      ).rejects.toMatchObject({
        code: 'NOT_INVITED',
        message: MSG.notInvited,
      });
      expect(otp.counts.issued).toBe(0);
      const missed = await store.sendsByEmail(email, dayStartIso(clock.now()));
      expect(missed).toEqual([
        expect.objectContaining({ email, success: false, ip: expect.any(String) }),
      ]);
      await allow(admin, email);
      expect(await store.whitelisted(email)).toBe(true);
      clock.advance(61_000);
      await expect(
        sendOtp(deps(store, otp.otp, clock), { email, terms, ip: uniqueIp() }),
      ).resolves.toBeUndefined();
      expect(otp.counts.issued).toBe(1);
      const today = await store.sendsByEmail(email, dayStartIso(new Date(NOON)));
      expect(today.filter((row) => row.success)).toHaveLength(1);
      expect(await store.latestAttempt(email)).toMatchObject({
        email,
        failCount: 0,
        invalidatedAt: null,
        verifiedAt: null,
      });
    } finally {
      await removeEmail(admin, email);
    }
  }, 30_000);

  it('rate_limit_hit 把窗口起点拨回两小时后重新计数', async () => {
    const admin = serviceClient(db);
    const storeA = storeOf(admin);
    const storeB = storeOf(admin);
    const ip = `t38-${crypto.randomUUID()}`;
    const key = `otp_verify_ip:${ip}`;
    try {
      for (let i = 0; i < VERIFY_IP_LIMIT; i += 1) {
        expect(await storeA.verifyHits(ip, 0)).toEqual({ count: 0, oldestMs: null });
      }
      const blocked = await storeB.verifyHits(ip, 0);
      expect(blocked.count).toBe(VERIFY_IP_LIMIT);
      expect(blocked.oldestMs).toBeGreaterThan(0);
      const counted = await admin
        .from('rate_limit_counter')
        .select('count,window_start')
        .eq('key', key)
        .maybeSingle();
      if (counted.error || !counted.data) raise('rate_limit_counter', counted.error?.code);
      expect(counted.data.count).toBe(VERIFY_IP_LIMIT + 1);

      // 不 sleep。当前窗口行改到两小时前，下一次 rate_limit_hit 落到新窗口。
      // update rate_limit_counter set window_start = window_start - interval '2 hours' where key = $1
      const past = new Date(
        Date.parse(String(counted.data.window_start)) - 2 * 3_600_000,
      ).toISOString();
      const shifted = await admin
        .from('rate_limit_counter')
        .update({ window_start: past })
        .eq('key', key)
        .select('window_start,count');
      if (shifted.error) raise('shift window', shifted.error.code);
      expect(await storeB.verifyHits(ip, 0)).toEqual({ count: 0, oldestMs: null });
      const rows = await admin.from('rate_limit_counter').select('count').eq('key', key);
      if (rows.error || !rows.data) raise('rate_limit_counter', rows.error?.code);
      expect(rows.data.map((row) => row.count).sort((a, b) => a - b)).toEqual([
        1,
        VERIFY_IP_LIMIT + 1,
      ]);
    } finally {
      await removeKey(admin, key);
    }
  }, 60_000);

  it('anon 读写 otp_send_log 与 otp_verify_attempt 被拒绝', async () => {
    const admin = serviceClient(db);
    const anon = createClient(db.url, db.anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const email = uniqueEmail();
    const stolen = uniqueEmail();
    const issued = new Date(NOON).toISOString();
    try {
      const log = await admin
        .from('otp_send_log')
        .insert({ email, ip: null, success: false, created_at: issued })
        .select('id')
        .single();
      if (log.error || log.data?.id == null) raise('seed log', log.error?.code);
      const attempt = await admin
        .from('otp_verify_attempt')
        .insert({ email, code_issued_at: issued, fail_count: 1 })
        .select('id')
        .single();
      if (attempt.error || attempt.data?.id == null) raise('seed attempt', attempt.error?.code);
      await denied(
        anon,
        admin,
        'otp_send_log',
        log.data.id,
        { success: true },
        { email: stolen, ip: null, success: true },
        'success',
        false,
      );
      await denied(
        anon,
        admin,
        'otp_verify_attempt',
        attempt.data.id,
        { fail_count: 4 },
        { email: stolen, code_issued_at: issued, fail_count: 0 },
        'fail_count',
        1,
      );
    } finally {
      await removeEmail(admin, email);
      await removeEmail(admin, stolen);
    }
  }, 30_000);
});
