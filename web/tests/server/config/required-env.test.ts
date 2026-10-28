import { afterEach, describe, expect, it, vi } from 'vitest';
import { register } from '@/instrumentation';
import { REQUIRED_ENV_NAMES, assertRequiredEnv } from '@/server/config/required-env';

const NAMES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
] as const;

const CANARY = {
  SUPABASE_URL: 'canary-url-9f3a',
  SUPABASE_SERVICE_ROLE_KEY: 'canary-role-9f3a',
  CRON_SECRET: 'canary-cron-9f3a',
  PPT_DOWNLOAD_SIGN_SECRET: 'canary-ppt-9f3a',
} as const;

function present(
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return { ...CANARY, APP_ENV: 'production', ...extra };
}

function messageOf(run: () => void): string {
  try {
    run();
  } catch (err) {
    const text = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    return text;
  }
  throw new Error('expected required env check to throw');
}

function expectNoCanaries(text: string): void {
  for (const value of Object.values(CANARY)) expect(text).not.toContain(value);
  expect(text).not.toContain('canary-');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('required env at production startup', () => {
  it('lists exactly the four production variables', () => {
    expect([...REQUIRED_ENV_NAMES]).toEqual([...NAMES]);
  });

  it('one missing -> fails', () => {
    const prodShapes = [
      { APP_ENV: 'production' },
      { APP_ENV: undefined },
      { APP_ENV: 'dev', VERCEL_ENV: 'production' },
    ];
    for (const shape of prodShapes) {
      for (const name of NAMES) {
        for (const empty of [undefined, '', '   ', '\n\t'] as const) {
          const env = present(shape);
          env[name] = empty;
          const text = messageOf(() => assertRequiredEnv(env));
          expect(text).toContain(`Missing required environment variables: ${name}`);
          expect(text).not.toContain('canary-');
          for (const other of NAMES) {
            if (other !== name) expect(text).not.toContain(other);
          }
        }
      }
    }
  });

  it('all present -> passes', () => {
    const envs = [
      present(),
      { ...CANARY },
      { ...CANARY, APP_ENV: 'production' },
      { ...CANARY, APP_ENV: 'prod' },
      { ...CANARY, APP_ENV: 'Staging' },
      { ...CANARY, APP_ENV: '', VERCEL_ENV: 'preview' },
      { ...CANARY, APP_ENV: 'dev', VERCEL_ENV: 'production' },
      { ...CANARY, SUPABASE_URL: ' https://db.example ' },
    ];
    for (const env of envs) expect(() => assertRequiredEnv(env)).not.toThrow();
  });

  it('dev/test APP_ENV not blocked', () => {
    const holes = [{}, ...NAMES.map((name) => ({ [name]: '' }))];
    const nonProd = [
      { APP_ENV: 'dev' },
      { APP_ENV: 'dev', NODE_ENV: 'test' },
      { APP_ENV: 'staging' },
      { APP_ENV: 'dev', VERCEL_ENV: 'preview' },
      { APP_ENV: 'staging', VERCEL_ENV: 'development', NODE_ENV: 'test' },
    ];
    for (const shape of nonProd) {
      expect(() => assertRequiredEnv(shape)).not.toThrow();
      for (const hole of holes) {
        expect(() => assertRequiredEnv({ ...CANARY, ...shape, ...hole })).not.toThrow();
      }
    }
  });

  it('error message contains no values', () => {
    const env = {
      APP_ENV: 'production',
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-role-SECRET-value',
      CRON_SECRET: 'cron-SECRET-value',
      PPT_DOWNLOAD_SIGN_SECRET: ' \n\t ',
    };
    const text = messageOf(() => assertRequiredEnv(env));
    expect(text).toContain(
      'Missing required environment variables: SUPABASE_URL, PPT_DOWNLOAD_SIGN_SECRET',
    );
    expect(text).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(text).not.toContain('CRON_SECRET');
    expect(text).not.toContain('svc-role-SECRET-value');
    expect(text).not.toContain('cron-SECRET-value');
    expect(text).not.toContain('SECRET-value');
  });

  it('nodejs instrumentation register fails startup when one required variable is missing', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NODE_ENV', 'test');
    for (const name of NAMES) vi.stubEnv(name, CANARY[name]);
    vi.stubEnv('CRON_SECRET', '');
    await expect(register()).rejects.toThrow(/Missing required environment variables: CRON_SECRET/);
    try {
      await register();
    } catch (err) {
      const text = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      expectNoCanaries(text);
      expect(text).not.toContain('SUPABASE_URL');
    }
  });

  it('nodejs instrumentation register does not block dev or the vitest APP_ENV', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('VERCEL_ENV', '');
    for (const name of NAMES) vi.stubEnv(name, '');
    await expect(register()).resolves.toBeUndefined();
  });
});
