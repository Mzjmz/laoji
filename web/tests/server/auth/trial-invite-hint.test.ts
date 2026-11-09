import { describe, expect, it } from 'vitest';
import { COPY } from '@/lib/generated/error-map';
import { TERMS_VERSION } from '@/lib/terms';
import { createMemoryStore } from '@/server/auth/memory';
import { MSG } from '@/server/auth/policy';
import { sendOtp } from '@/server/auth/service';
import { logTrialInviteHint } from '@/server/auth/trial-hint';
import type { AuthDeps, SessionPort } from '@/server/auth/types';

describe('trial invite hint', () => {
  it('只在 dev 且本机 55321 时打印固定行', () => {
    const lines: string[] = [];
    const sink = (line: string) => lines.push(line);
    logTrialInviteHint({ APP_ENV: 'production', SUPABASE_URL: 'http://127.0.0.1:55321' }, sink);
    logTrialInviteHint({ APP_ENV: 'dev', SUPABASE_URL: 'https://abc.supabase.co' }, sink);
    logTrialInviteHint({ APP_ENV: 'dev', SUPABASE_URL: 'http://127.0.0.1:55322' }, sink);
    logTrialInviteHint({ APP_ENV: 'dev', SUPABASE_URL: 'http://localhost:55321' }, sink);
    expect(lines).toEqual([]);
    logTrialInviteHint({ APP_ENV: 'dev', SUPABASE_URL: 'http://127.0.0.1:55321/' }, sink);
    expect(lines).toEqual(['hint: trial.mjs --invite']);
  });

  it('NOT_INVITED 的响应仍是 S25，日志不含邮箱', async () => {
    const lines: string[] = [];
    const prev = console.info;
    const prevUrl = process.env.SUPABASE_URL;
    console.info = (line?: unknown) => lines.push(String(line));
    process.env.APP_ENV = 'dev';
    process.env.SUPABASE_URL = 'http://127.0.0.1:55321';
    const email = 't8402-nope@example.com';
    const deps = {
      store: createMemoryStore(),
      otp: {
        async issue() {},
        async verify() {
          return null;
        },
      },
      sessions: {} as SessionPort,
      clock: { now: () => new Date('2026-10-29T04:00:00.000Z') },
      events: null,
    } as AuthDeps;
    try {
      await expect(
        sendOtp(deps, { email, terms: TERMS_VERSION, ip: '203.0.8.8' }),
      ).rejects.toMatchObject({
        code: 'NOT_INVITED',
        status: 403,
        message: MSG.notInvited,
      });
    } finally {
      console.info = prev;
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
    }
    expect(lines).toEqual(['hint: trial.mjs --invite']);
    expect(lines.join('\n')).not.toContain(email);
    expect(MSG.notInvited).toBe(COPY['auth.not_invited']);
  });
});
