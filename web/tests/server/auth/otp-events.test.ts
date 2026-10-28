import { describe, expect, it, vi } from 'vitest';
import { harness, ip, otp, TERMS } from './harness';

const agreed = (email: string) => ({ email, agreed_terms_version: TERMS });
const PROBE = 'probe.local@mail.example.com';

function blob(events: { props: Record<string, unknown> }[]): string {
  return JSON.stringify(events.map((e) => e.props));
}

describe('login_code_send', () => {
  it('AC-09-13 成功与冷却只记 result，不含邮箱和 email_domain', async () => {
    const h = harness();
    expect((await otp(agreed(' New@Example.com '))).status).toBe(204);
    expect((await otp(agreed('new@example.com'))).status).toBe(429);
    expect(h.events.map((e) => ({ name: e.name, user_id: e.user_id, props: e.props }))).toEqual([
      { name: 'login_code_send', user_id: null, props: { result: 'sent' } },
      { name: 'login_code_send', user_id: null, props: { result: 'rate' } },
    ]);
    const text = blob(h.events);
    expect(text).not.toContain('new@example.com');
    expect(text).not.toContain('email_domain');
    expect(text).not.toContain('@');
  });

  it('AC-09-13 白名单拒绝只记域名，不记本地部分', async () => {
    const h = harness();
    expect((await otp(agreed(PROBE))).status).toBe(403);
    expect(h.events.map((e) => e.props)).toEqual([
      { result: 'whitelist', email_domain: 'mail.example.com' },
    ]);
    expect(blob(h.events)).not.toContain('probe.local');
    expect(blob(h.events)).not.toContain(PROBE);
  });

  it('AC-09-13 发信失败记 send_fail，日限额记 rate，都不带邮箱', async () => {
    const h = harness({ quotas: { otp_email_daily: 1 } });
    h.mailer.fail = true;
    expect((await otp(agreed('new@example.com'))).status).toBe(502);
    h.mailer.fail = false;
    expect((await otp(agreed('new@example.com'))).status).toBe(204);
    h.advance(61_000);
    expect((await otp(agreed('new@example.com'))).status).toBe(429);
    expect(h.events.map((e) => e.props)).toEqual([
      { result: 'send_fail' },
      { result: 'sent' },
      { result: 'rate' },
    ]);
    expect(blob(h.events)).not.toContain('new@example.com');
    expect(blob(h.events)).not.toContain('email_domain');
  });

  it('AC-09-13 IP 频控记 rate，不带域名', async () => {
    const h = harness({ quotas: { otp_ip_hourly: 1 } });
    expect((await otp(agreed(PROBE), ip('203.0.113.9'))).status).toBe(403);
    expect((await otp(agreed('other@example.com'), ip('203.0.113.9'))).status).toBe(429);
    expect(h.events.map((e) => e.props)).toEqual([
      { result: 'whitelist', email_domain: 'mail.example.com' },
      { result: 'rate' },
    ]);
    expect(blob(h.events)).not.toContain('probe.local');
    expect(blob(h.events)).not.toContain('other@');
  });

  it('协议未同意和停用账号不上报 login_code_send', async () => {
    const h = harness({
      profiles: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'disabled@example.com',
          status: 'disabled',
          onboarded: false,
          agreedTermsVersion: TERMS,
          agreedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    expect((await otp({ email: 'new@example.com' })).status).toBe(400);
    expect((await otp(agreed('disabled@example.com'))).status).toBe(403);
    expect(h.events).toEqual([]);
  });

  it('事件写入失败不改变发码结果，日志不含邮箱', async () => {
    const h = harness();
    h.eventSink.insertEvents = async () => {
      throw new Error(`db down ${PROBE}`);
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await otp(agreed('new@example.com'))).status).toBe(204);
      expect(h.mailer.sent).toHaveLength(1);
      const logged = spy.mock.calls.flat().join('\n');
      expect(logged).toContain('EVENT_WRITE_FAILED');
      expect(logged).toContain('login_code_send');
      expect(logged).not.toContain('new@example.com');
      expect(logged).not.toContain(PROBE);
    } finally {
      spy.mockRestore();
    }
  });

  describe('AC-09-13 每个 result 分支各一条（whitelist 见上方专用用例）', () => {
    it('sent：发码成功只记 result=sent', async () => {
      const h = harness();
      expect((await otp(agreed('new@example.com'))).status).toBe(204);
      expect(h.events.map((e) => e.props)).toEqual([{ result: 'sent' }]);
      expect(blob(h.events)).not.toContain('@');
    });

    it('rate：日限额用尽只记 result=rate', async () => {
      const h = harness({ quotas: { otp_email_daily: 0 } });
      expect((await otp(agreed('new@example.com'))).status).toBe(429);
      expect(h.events.map((e) => e.props)).toEqual([{ result: 'rate' }]);
      expect(blob(h.events)).not.toContain('@');
    });

    it('send_fail：发信失败只记 result=send_fail', async () => {
      const h = harness();
      h.mailer.fail = true;
      expect((await otp(agreed('new@example.com'))).status).toBe(502);
      expect(h.events.map((e) => e.props)).toEqual([{ result: 'send_fail' }]);
      expect(blob(h.events)).not.toContain('@');
    });
  });
});
