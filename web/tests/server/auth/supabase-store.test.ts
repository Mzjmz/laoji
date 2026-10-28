import { describe, expect, it } from 'vitest';
import { createSupabaseOtp } from '@/server/auth/supabase-otp';
import { createSupabaseAuthStore, type AuthDb } from '@/server/auth/supabase-store';

interface Rec {
  op: 'select' | 'insert' | 'update';
  table: string;
  filters: { kind: string; column: string; value: unknown }[];
  values?: Record<string, unknown>;
}

function fakeDb(): { db: AuthDb; recs: Rec[] } {
  const recs: Rec[] = [];
  const respond = (rec: Rec): { data: unknown } => {
    if (rec.table === 'public_config') return { data: { value: '2026-10-v1' } };
    if (rec.table === 'quota_config') return { data: { default_value: 7 } };
    if (rec.table === 'invite_whitelist') return { data: { email: 'a@b.co' } };
    if (rec.table === 'otp_verify_attempt' && rec.op === 'select') {
      return {
        data: {
          email: 'a@b.co',
          code_issued_at: '2026-10-23T02:00:00.000Z',
          fail_count: 4,
          invalidated_at: null,
          verified_at: null,
        },
      };
    }
    if (rec.op === 'select') return { data: rec.table === 'otp_send_log' ? [] : null };
    return { data: null };
  };
  const db: AuthDb = {
    rpc() {
      return Promise.resolve({ data: null, error: { message: 'unexpected rpc' } });
    },
    from(table) {
      const rec: Rec = { op: 'select', table, filters: [] };
      const snap = () => {
        recs.push({
          op: rec.op,
          table: rec.table,
          filters: rec.filters.map((f) => ({ ...f })),
          values: rec.values ? { ...rec.values } : undefined,
        });
      };
      const q = {
        select() {
          rec.op = 'select';
          return q;
        },
        insert(values: Record<string, unknown>) {
          rec.op = 'insert';
          rec.values = values;
          return q;
        },
        update(values: Record<string, unknown>) {
          rec.op = 'update';
          rec.values = values;
          return q;
        },
        eq(column: string, value: unknown) {
          rec.filters.push({ kind: 'eq', column, value });
          return q;
        },
        is(column: string, value: null) {
          rec.filters.push({ kind: 'is', column, value });
          return q;
        },
        gte(column: string, value: string) {
          rec.filters.push({ kind: 'gte', column, value });
          return q;
        },
        order() {
          return q;
        },
        limit() {
          return q;
        },
        maybeSingle() {
          snap();
          const data = (respond(rec).data ?? null) as Record<string, unknown> | null;
          return Promise.resolve({ data, error: null });
        },
        then(
          onFulfilled?:
            ((value: { data: Record<string, unknown>[] | null; error: null }) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null,
        ) {
          snap();
          const raw = respond(rec).data;
          const data = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
          return Promise.resolve({ data, error: null as null }).then(onFulfilled, onRejected);
        },
      };
      return q as unknown as ReturnType<AuthDb['from']>;
    },
  };
  return { db, recs };
}

describe('supabase auth store', () => {
  it('查询带 email、key 或时间，更新带 email 或 user id', async () => {
    const { db, recs } = fakeDb();
    const store = createSupabaseAuthStore(db);
    expect(await store.termsVersion()).toBe('2026-10-v1');
    expect(await store.quota('otp_email_daily')).toBe(7);
    expect(await store.whitelisted('a@b.co')).toBe(true);
    expect(await store.profileByEmail('a@b.co')).toBeNull();
    expect(await store.sendsByEmail('a@b.co', '2026-10-23T00:00:00.000Z')).toEqual([]);
    expect(await store.sendsByIp(null, '2026-10-23T00:00:00.000Z')).toEqual([]);
    await store.addSendLog({
      email: 'a@b.co',
      ip: '203.0.113.1',
      success: true,
      createdAt: '2026-10-23T02:00:00.000Z',
    });
    expect((await store.latestAttempt('a@b.co'))?.failCount).toBe(4);
    await store.invalidateOpen('a@b.co', '2026-10-23T02:01:00.000Z');
    await store.addAttempt('a@b.co', '2026-10-23T02:01:00.000Z');
    const failed = await store.recordFailure(
      'a@b.co',
      '2026-10-23T02:00:00.000Z',
      '2026-10-23T02:02:00.000Z',
    );
    expect(failed.failCount).toBe(5);
    expect(failed.invalidatedAt).toBe('2026-10-23T02:02:00.000Z');
    await store.markVerified('a@b.co', '2026-10-23T02:00:00.000Z', '2026-10-23T02:03:00.000Z');
    await store.insertProfile({
      id: '44444444-4444-4444-4444-444444444444',
      email: 'a@b.co',
      status: 'active',
      onboarded: false,
      agreedTermsVersion: '2026-10-v1',
      agreedAt: '2026-10-23T02:03:00.000Z',
      lastLoginAt: '2026-10-23T02:03:00.000Z',
    });
    await store.touchLogin('44444444-4444-4444-4444-444444444444', '2026-10-23T02:04:00.000Z');

    for (const rec of recs) {
      if (rec.op === 'insert') {
        expect(rec.values?.email ?? rec.values?.id).toBeTruthy();
        continue;
      }
      const scoped = rec.filters.some(
        (f) => f.kind === 'eq' || f.kind === 'gte' || f.kind === 'is',
      );
      expect(scoped, `${rec.op} ${rec.table}`).toBe(true);
    }
    const updates = recs.filter((r) => r.op === 'update');
    expect(updates.every((r) => r.filters.some((f) => f.kind === 'eq'))).toBe(true);
    expect(
      recs.some((r) => r.table === 'otp_send_log' && r.filters.some((f) => f.column === 'email')),
    ).toBe(true);
    expect(recs.some((r) => r.filters.some((f) => f.column === 'ip' && f.kind === 'is'))).toBe(
      true,
    );
  });
});

describe('supabase otp port', () => {
  it('signInWithOtp 失败映射为 EMAIL_SEND_FAILED，且不把上游文案带回', async () => {
    const otpPort = createSupabaseOtp({
      auth: {
        signInWithOtp: async (args) => {
          expect(args).toEqual({ email: 'a@b.co', options: { shouldCreateUser: true } });
          return { error: { message: 'smtp a@b.co' } };
        },
        verifyOtp: async () => ({ data: { user: null, session: null }, error: { message: 'bad' } }),
      },
    });
    await expect(otpPort.issue('a@b.co')).rejects.toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      message: '发送失败，请稍后重试',
    });
    expect(await otpPort.verify('a@b.co', '123456')).toBeNull();
  });

  it('verifyOtp 成功交出 user id 与会话，供 BFF 写入 cookie', async () => {
    const otpPort = createSupabaseOtp({
      auth: {
        signInWithOtp: async () => ({ error: null }),
        verifyOtp: async (args) => {
          expect(args.type).toBe('email');
          return {
            data: {
              user: { id: '55555555-5555-5555-5555-555555555555' },
              session: { access_token: 'access', refresh_token: 'refresh', expires_at: 1 },
            },
            error: null,
          };
        },
      },
    });
    await expect(otpPort.issue('a@b.co')).resolves.toBeUndefined();
    expect(await otpPort.verify('a@b.co', '123456')).toEqual({
      userId: '55555555-5555-5555-5555-555555555555',
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 1,
    });
  });
});
