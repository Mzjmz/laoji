import { describe, expect, it } from 'vitest';
import { OTP_TTL_MS } from '@/server/auth/policy';
import { assertCookieFlags, harness, ip, otp, TERMS, verify } from './harness';

const send = (email: string, headers?: Record<string, string>) =>
  otp({ email, agreed_terms_version: TERMS }, headers);

async function issued(h: ReturnType<typeof harness>, email = 'new@example.com') {
  expect((await send(email)).status).toBe(204);
  return h.mailer.sent.at(-1)?.code ?? '';
}

describe('POST /auth/verify', () => {
  it('AC-01-5 超过 10 分钟 OTP_EXPIRED；刚好 10 分钟仍有效', async () => {
    const expired = harness();
    const code = await issued(expired);
    expired.advance(OTP_TTL_MS + 1);
    const res = await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: 'OTP_EXPIRED', details: { reason: 'expired' } });

    const edge = harness();
    const ok = await issued(edge);
    edge.advance(OTP_TTL_MS);
    const pass = await verify({ email: 'new@example.com', code: ok, agreed_terms_version: TERMS });
    expect(pass.status).toBe(200);
  });

  it('AC-01-6 连错 5 次后正确码仍失效；第 1–4 次 remaining_attempts 为 4,3,2,1', async () => {
    const h = harness();
    const code = await issued(h);
    const left: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await verify({
        email: 'new@example.com',
        code: '000000',
        agreed_terms_version: TERMS,
      });
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ code: 'OTP_INVALID' });
      left.push((res.json?.details as { remaining_attempts: number }).remaining_attempts);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    const fifth = await verify({
      email: 'new@example.com',
      code: '000000',
      agreed_terms_version: TERMS,
    });
    expect(fifth.json).toMatchObject({ code: 'OTP_EXPIRED', details: { reason: 'invalidated' } });
    const sixth = await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS });
    expect(sixth.status).toBe(400);
    expect(sixth.json).toMatchObject({ code: 'OTP_EXPIRED', details: { reason: 'invalidated' } });
  });

  it('AC-01-7 新用户写入 profile（协议版本与同意时间）并返回 is_new_user', async () => {
    const h = harness();
    const code = await issued(h);
    const res = await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ is_new_user: true, onboarded: false });
    const profile = await h.store.profileByEmail('new@example.com');
    expect(profile).toMatchObject({
      email: 'new@example.com',
      status: 'active',
      onboarded: false,
      agreedTermsVersion: TERMS,
      agreedAt: h.now().toISOString(),
    });
    assertCookieFlags(res.res);
  });

  it('未发过码 OTP_INVALID；旧码在新发之后不能登录', async () => {
    const h = harness();
    const none = await verify({
      email: 'new@example.com',
      code: '123456',
      agreed_terms_version: TERMS,
    });
    expect(none.json).toMatchObject({ code: 'OTP_INVALID', details: { remaining_attempts: 5 } });
    const first = await issued(h);
    h.advance(61_000);
    const second = await issued(h);
    const old = await verify({
      email: 'new@example.com',
      code: first,
      agreed_terms_version: TERMS,
    });
    expect(old.json).toMatchObject({ code: 'OTP_INVALID' });
    const neu = await verify({
      email: 'new@example.com',
      code: second,
      agreed_terms_version: TERMS,
    });
    expect(neu.status).toBe(200);
  });

  it('验证码只能用一次', async () => {
    const h = harness();
    const code = await issued(h);
    expect(
      (await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS })).status,
    ).toBe(200);
    const again = await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS });
    expect(again.json).toMatchObject({ code: 'OTP_EXPIRED', details: { reason: 'expired' } });
  });

  it('同 IP 每小时第 31 次校验 RATE_LIMITED，Retry-After 为秒', async () => {
    harness();
    for (let i = 0; i < 30; i++) {
      const res = await verify(
        { email: 'new@example.com', code: '123456', agreed_terms_version: TERMS },
        ip('203.0.113.30'),
      );
      expect(res.status).toBe(400);
    }
    const blocked = await verify(
      { email: 'new@example.com', code: '123456', agreed_terms_version: TERMS },
      ip('203.0.113.30'),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'verify_ip' } });
    expect(blocked.res.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(blocked.res.headers.get('retry-after')).toBe('3600');
  });

  it('verify 对停用账号返回 403 ACCOUNT_DISABLED', async () => {
    const h = harness({
      profiles: [
        {
          id: '22222222-2222-2222-2222-222222222222',
          email: 'new@example.com',
          status: 'active',
          onboarded: false,
          agreedTermsVersion: TERMS,
          agreedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const code = await issued(h);
    const profile = await h.store.profileByEmail('new@example.com');
    if (!profile) throw new Error('profile');
    profile.status = 'disabled';
    const res = await verify({ email: 'new@example.com', code, agreed_terms_version: TERMS });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'ACCOUNT_DISABLED' });
    expect(res.res.headers.getSetCookie()).toEqual([]);
  });

  it('verify 未同意协议 TERMS_NOT_AGREED', async () => {
    const h = harness();
    const code = await issued(h);
    const res = await verify({ email: 'new@example.com', code, agreed_terms_version: '' });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: 'TERMS_NOT_AGREED' });
  });

  it('验证码格式不对 VALIDATION_ERROR', async () => {
    harness();
    const res = await verify({ email: 'new@example.com', code: '12', agreed_terms_version: TERMS });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'code' } });
  });
});
