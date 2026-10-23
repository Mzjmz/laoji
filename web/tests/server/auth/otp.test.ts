import { describe, expect, it, vi } from 'vitest';
import { harness, ip, otp, TERMS } from './harness';

const agreed = (email: string, extra?: Record<string, unknown>) => ({
  email,
  agreed_terms_version: TERMS,
  ...extra,
});

describe('POST /auth/otp', () => {
  it('AC-01-2 输入 abc@ 返回 VALIDATION_ERROR，不发信不计数', async () => {
    const h = harness();
    const res = await otp(agreed('abc@'));
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'email', reason: 'invalid_format' },
    });
    expect(h.mailer.sent).toEqual([]);
    h.advance(61_000);
    const again = await otp(agreed('new@example.com'));
    expect(again.status).toBe(204);
  });

  it('AC-01-3 白名单内发 6 位码；立刻再发 60 秒冷却', async () => {
    const h = harness();
    const res = await otp(agreed(' New@Example.com '));
    expect(res.status).toBe(204);
    expect(h.mailer.sent).toHaveLength(1);
    expect(h.mailer.sent[0]).toEqual({
      email: 'new@example.com',
      code: expect.stringMatching(/^\d{6}$/),
    });
    const again = await otp(agreed('new@example.com'));
    expect(again.status).toBe(429);
    expect(again.json).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'cooldown' } });
    expect(again.res.headers.get('retry-after')).toBe('60');
    expect(h.mailer.sent).toHaveLength(1);
  });

  it('AC-01-4 同一邮箱当天第 11 次 RATE_LIMITED，不发信，Retry-After 为距上海 0 点的秒', async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      if (i) h.advance(61_000);
      expect((await otp(agreed('new@example.com'))).status).toBe(204);
    }
    h.advance(61_000);
    const blocked = await otp(agreed('new@example.com'));
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'email_daily' } });
    // 起点 2026-10-23T02:00:00Z，中间推进 10 次 61 秒 → 02:10:10Z；上海日结束于 16:00Z，差 49790 秒。
    expect(blocked.res.headers.get('retry-after')).toBe('49790');
    expect(h.mailer.sent).toHaveLength(10);
  });

  it('quota_config.otp_email_daily 覆盖默认 10', async () => {
    const h = harness({ quotas: { otp_email_daily: 2 } });
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    h.advance(61_000);
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    h.advance(61_000);
    const blocked = await otp(agreed('new@example.com'));
    expect(blocked.json).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'email_daily' } });
  });

  it('AC-01-10 格式合法且未触频控的白名单外邮箱 403 NOT_INVITED，不发信不建用户', async () => {
    const h = harness();
    const res = await otp(agreed('outsider@example.com'), ip('203.0.113.8'));
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'NOT_INVITED' });
    expect(h.mailer.sent).toEqual([]);
    expect(await h.store.profileByEmail('outsider@example.com')).toBeNull();
  });

  it('频控在白名单之前，白名单外同样计数', async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      if (i) h.advance(61_000);
      const res = await otp(agreed('outsider@example.com'));
      expect(res.status).toBe(403);
      expect(res.json).toMatchObject({ code: 'NOT_INVITED' });
    }
    h.advance(61_000);
    const blocked = await otp(agreed('outsider@example.com'));
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({ code: 'RATE_LIMITED' });
    expect(h.mailer.sent).toEqual([]);
    expect(await h.store.profileByEmail('outsider@example.com')).toBeNull();
  });

  it('AC-G-10 同一 IP 1 小时内第 21 次（不同邮箱）RATE_LIMITED，不发信', async () => {
    const h = harness();
    for (let i = 0; i < 20; i++) {
      const res = await otp(agreed(`u${i}@example.com`), ip('203.0.113.21'));
      expect(res.status).toBe(403);
    }
    const blocked = await otp(agreed('u20@example.com'), ip('203.0.113.21'));
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'ip_hourly' } });
    expect(blocked.res.headers.get('retry-after')).toBe('3600');
    expect(h.mailer.sent).toEqual([]);
  });

  it('AC-01-11 邮件失败 EMAIL_SEND_FAILED，不建尝试、可立刻重试', async () => {
    const h = harness();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.mailer.fail = true;
    const res = await otp(agreed('new@example.com'));
    expect(res.status).toBe(502);
    expect(res.json).toMatchObject({ code: 'EMAIL_SEND_FAILED' });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('new@example.com');
    spy.mockRestore();
    h.mailer.fail = false;
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    expect(await h.store.latestAttempt('new@example.com')).not.toBeNull();
  });

  it('未同意或协议版本不对 TERMS_NOT_AGREED，且不消耗频控', async () => {
    harness();
    const missing = await otp({ email: 'new@example.com' });
    expect(missing.status).toBe(400);
    expect(missing.json).toMatchObject({ code: 'TERMS_NOT_AGREED' });
    const wrong = await otp(agreed('new@example.com', { agreed_terms_version: 'nope' }));
    expect(wrong.json).toMatchObject({ code: 'TERMS_NOT_AGREED' });
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
  });

  it('停用账号 ACCOUNT_DISABLED，不发信', async () => {
    const h = harness({
      profiles: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          email: 'disabled@example.com',
          status: 'disabled',
          onboarded: false,
          agreedTermsVersion: TERMS,
          agreedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const res = await otp(agreed('disabled@example.com'));
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'ACCOUNT_DISABLED' });
    expect(h.mailer.sent).toEqual([]);
  });

  it('新发码让旧码失效', async () => {
    const h = harness();
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    const first = (await h.store.latestAttempt('new@example.com'))?.codeIssuedAt;
    h.advance(61_000);
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    const attempts = h.store;
    const latest = await attempts.latestAttempt('new@example.com');
    expect(latest?.codeIssuedAt).not.toBe(first);
    expect(latest?.invalidatedAt).toBeNull();
    expect(h.mailer.sent).toHaveLength(2);
  });
});
