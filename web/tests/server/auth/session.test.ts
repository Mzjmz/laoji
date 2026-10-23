import { describe, expect, it, vi } from 'vitest';
import { REFRESH_TTL_MS } from '@/server/auth/policy';
import { createSessionPort } from '@/server/auth/session';
import {
  assertCookieFlags,
  cookieHeader,
  harness,
  logout,
  otp,
  refresh,
  TERMS,
  verify,
} from './harness';

const OLD: Parameters<typeof harness>[0] = {
  profiles: [
    {
      id: '33333333-3333-3333-3333-333333333333',
      email: 'old@example.com',
      status: 'active',
      onboarded: true,
      agreedTermsVersion: TERMS,
      agreedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
};

describe('会话 cookie', () => {
  it('AC-01-8 老用户登录：httpOnly cookie、响应体无 refresh token、省略请求体能刷新', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const h = harness(OLD);
    expect((await otp({ email: 'old@example.com', agreed_terms_version: TERMS })).status).toBe(204);
    const code = h.mailer.sent[0].code;
    const logged = await verify({ email: 'old@example.com', code, agreed_terms_version: TERMS });
    expect(logged.status).toBe(200);
    expect(logged.json).toMatchObject({
      is_new_user: false,
      onboarded: true,
      session: { expires_at: expect.any(Number) },
    });
    const session = logged.json?.session as { access_token?: string; refresh_token?: string };
    expect(session.access_token).toEqual(expect.any(String));
    expect(session.refresh_token).toBeUndefined();
    expect(logged.text).not.toContain('refresh_token');
    expect(logged.res.headers.get('retry-after')).toBeNull();
    assertCookieFlags(logged.res);
    const expires = (logged.json?.session as { expires_at: number }).expires_at;
    expect(expires).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 3500);

    const profile = await h.store.profileByEmail('old@example.com');
    expect(profile?.agreedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const next = await refresh(undefined, { cookie: cookieHeader(logged.res) });
    expect(next.status).toBe(200);
    expect(next.text).not.toContain('refresh_token');
    expect((next.json as { access_token: string }).access_token).toEqual(expect.any(String));
    assertCookieFlags(next.res);

    h.advance(REFRESH_TTL_MS - 1000);
    const still = await refresh(undefined, { cookie: cookieHeader(next.res) });
    expect(still.status).toBe(200);

    // 刷新把 30 天不活动窗口从当前时刻重算，刚刷新过的 cookie 不会立刻失效。
    h.advance(2000);
    const extended = await refresh(undefined, { cookie: cookieHeader(still.res) });
    expect(extended.status).toBe(200);

    h.advance(REFRESH_TTL_MS);
    const dead = await refresh(undefined, { cookie: cookieHeader(extended.res) });
    expect(dead.status).toBe(401);
    expect(dead.json).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('logout 清 cookie，旧 cookie 不能再刷新', async () => {
    const h = harness(OLD);
    await otp({ email: 'old@example.com', agreed_terms_version: TERMS });
    const logged = await verify({
      email: 'old@example.com',
      code: h.mailer.sent[0].code,
      agreed_terms_version: TERMS,
    });
    const out = await logout({ cookie: cookieHeader(logged.res) });
    expect(out.status).toBe(204);
    expect(out.res.headers.getSetCookie().some((line) => /Max-Age=0/i.test(line))).toBe(true);
    const again = await refresh(undefined, { cookie: cookieHeader(logged.res) });
    expect(again.status).toBe(401);
  });

  it('请求体里的 refresh token 可用，响应仍不返回它', async () => {
    const clock = { now: () => new Date() };
    const port = createSessionPort({ clock });
    const issued = port.issue({
      userId: '33333333-3333-3333-3333-333333333333',
      email: 'old@example.com',
    });
    const out = await port.refresh(
      new Request('http://local/api/v1/auth/refresh'),
      issued.refreshToken,
    );
    expect(out?.session.refreshToken).not.toBe(issued.refreshToken);
    expect(out?.session.accessToken).toEqual(expect.any(String));
    const missing = await port.refresh(new Request('http://local/api/v1/auth/refresh'), undefined);
    expect(missing).toBeNull();
  });
});
