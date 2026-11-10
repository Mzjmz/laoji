import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isLocalTrial, isTrialBridge } from '@/server/config/local-trial';

const LOOPBACK = 'http://127.0.0.1:55321';
const LOCALHOST = 'http://localhost:55321';

describe('isLocalTrial', () => {
  it.each([
    {
      name: 'dev and 127.0.0.1:55321',
      env: { APP_ENV: 'dev', SUPABASE_URL: LOOPBACK },
      want: true,
    },
    {
      name: 'dev, preview, localhost:55321',
      env: { APP_ENV: 'dev', VERCEL_ENV: 'preview', SUPABASE_URL: LOCALHOST },
      want: true,
    },
    {
      name: 'origin ignores a path',
      env: { APP_ENV: 'dev', SUPABASE_URL: `${LOOPBACK}/rest/v1` },
      want: true,
    },
    {
      name: 'staging URL',
      env: { APP_ENV: 'dev', SUPABASE_URL: 'http://127.0.0.1:3100' },
      want: false,
    },
    {
      name: 'hosted supabase.co',
      env: { APP_ENV: 'dev', SUPABASE_URL: 'https://abc.supabase.co' },
      want: false,
    },
    {
      name: 'APP_ENV production',
      env: { APP_ENV: 'production', SUPABASE_URL: LOOPBACK },
      want: false,
    },
    {
      name: 'VERCEL_ENV production',
      env: { APP_ENV: 'dev', VERCEL_ENV: 'production', SUPABASE_URL: LOOPBACK },
      want: false,
    },
    {
      name: 'port 55322',
      env: { APP_ENV: 'dev', SUPABASE_URL: 'http://127.0.0.1:55322' },
      want: false,
    },
    {
      name: 'APP_ENV staging even with the trial origin',
      env: { APP_ENV: 'staging', SUPABASE_URL: LOOPBACK },
      want: false,
    },
    {
      name: 'missing SUPABASE_URL',
      env: { APP_ENV: 'dev' },
      want: false,
    },
    {
      name: 'invalid SUPABASE_URL',
      env: { APP_ENV: 'dev', SUPABASE_URL: 'not a url' },
      want: false,
    },
  ])('$name → $want', ({ env, want }) => {
    expect(isLocalTrial(env)).toBe(want);
  });
});

describe('isTrialBridge', () => {
  const trial = { APP_ENV: 'dev', SUPABASE_URL: LOOPBACK, LLM_PROVIDER: 'bridge' };

  it('本机试用且 LLM_PROVIDER 恰好是 bridge', () => {
    expect(isTrialBridge(trial)).toBe(true);
    expect(isTrialBridge({ ...trial, SUPABASE_URL: LOCALHOST })).toBe(true);
  });

  it('fixture 的 xai、缺省、大小写和尾部空格都不是 bridge', () => {
    expect(isTrialBridge({ ...trial, LLM_PROVIDER: 'xai' })).toBe(false);
    expect(isTrialBridge({ APP_ENV: 'dev', SUPABASE_URL: LOOPBACK })).toBe(false);
    expect(isTrialBridge({ ...trial, LLM_PROVIDER: 'Bridge' })).toBe(false);
    expect(isTrialBridge({ ...trial, LLM_PROVIDER: 'bridge ' })).toBe(false);
  });

  it('不是本机试用时，即使 LLM_PROVIDER 是 bridge 也为 false', () => {
    expect(
      isTrialBridge({
        APP_ENV: 'dev',
        SUPABASE_URL: 'http://127.0.0.1:3100',
        LLM_PROVIDER: 'bridge',
      }),
    ).toBe(false);
    expect(
      isTrialBridge({
        APP_ENV: 'dev',
        VERCEL_ENV: 'production',
        SUPABASE_URL: LOOPBACK,
        LLM_PROVIDER: 'bridge',
      }),
    ).toBe(false);
  });

  it('根布局把 isTrialBridge(process.env) 传给 Providers', () => {
    const layout = fs.readFileSync(path.resolve(__dirname, '../../../src/app/layout.tsx'), 'utf8');
    expect(layout).toContain('isTrialBridge(process.env)');
    expect(layout).toContain('trialBridge={trialBridge}');
  });
});
