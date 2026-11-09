import { afterEach, describe, expect, it, vi } from 'vitest';
import { register } from '@/instrumentation';
import {
  REQUIRED_ENV_EQUALS,
  REQUIRED_ENV_NAMES,
  assertRequiredEnv,
} from '@/server/config/required-env';

const NAMES = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
] as const;

const CANARY = {
  SUPABASE_URL: 'canary-url-9f3a',
  SUPABASE_ANON_KEY: 'canary-anon-9f3a',
  SUPABASE_SERVICE_ROLE_KEY: 'canary-role-9f3a',
  CRON_SECRET: 'canary-cron-9f3a',
  PPT_DOWNLOAD_SIGN_SECRET: 'canary-ppt-9f3a',
} as const;

const EQUALS = {
  AUTH_USE_SUPABASE_OTP: 'true',
  PREP_REPO: 'supabase',
  PPT_REPO: 'supabase',
} as const;

function present(
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return { ...CANARY, ...EQUALS, APP_ENV: 'production', ...extra };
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
  it('lists exactly the five production variables', () => {
    expect([...REQUIRED_ENV_NAMES]).toEqual([...NAMES]);
    expect(REQUIRED_ENV_EQUALS.map(([name, expected]) => `${name}=${expected}`)).toEqual([
      'AUTH_USE_SUPABASE_OTP=true',
      'PREP_REPO=supabase',
      'PPT_REPO=supabase',
    ]);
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
      { ...CANARY, ...EQUALS },
      { ...CANARY, ...EQUALS, APP_ENV: 'production' },
      { ...CANARY, ...EQUALS, APP_ENV: 'prod' },
      { ...CANARY, ...EQUALS, APP_ENV: 'Staging' },
      { ...CANARY, ...EQUALS, APP_ENV: '', VERCEL_ENV: 'preview' },
      { ...CANARY, ...EQUALS, APP_ENV: 'dev', VERCEL_ENV: 'production' },
      { ...CANARY, ...EQUALS, SUPABASE_URL: ' https://db.example ' },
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
      SUPABASE_ANON_KEY: 'anon-SECRET-value',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-role-SECRET-value',
      CRON_SECRET: 'cron-SECRET-value',
      PPT_DOWNLOAD_SIGN_SECRET: ' \n\t ',
      ...EQUALS,
    };
    const text = messageOf(() => assertRequiredEnv(env));
    expect(text).toContain(
      'Missing required environment variables: SUPABASE_URL, PPT_DOWNLOAD_SIGN_SECRET',
    );
    expect(text).not.toContain('SUPABASE_ANON_KEY');
    expect(text).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(text).not.toContain('CRON_SECRET');
    expect(text).not.toContain('anon-SECRET-value');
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

const PROD_SHAPES = [
  { APP_ENV: 'production' },
  { APP_ENV: undefined },
  { APP_ENV: 'dev', VERCEL_ENV: 'production' },
  { APP_ENV: 'staging', VERCEL_ENV: 'production' },
] as const;

function errorLine(run: () => void): string {
  const line = messageOf(run).split('\n')[0];
  if (!line) throw new Error('missing error line');
  return line;
}

describe('Q31-01 production startup gate', () => {
  it('missing SUPABASE_ANON_KEY refuses start', async () => {
    for (const shape of PROD_SHAPES) {
      for (const empty of [undefined, '', '   ', '\n\t'] as const) {
        const env = present(shape);
        env.SUPABASE_ANON_KEY = empty;
        const text = messageOf(() => assertRequiredEnv(env));
        expect(text.split('\n')[0]).toBe(
          'Missing required environment variables: SUPABASE_ANON_KEY',
        );
        expectNoCanaries(text);
        for (const other of NAMES) {
          if (other !== 'SUPABASE_ANON_KEY') expect(text).not.toContain(other);
        }
      }
    }

    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NODE_ENV', 'test');
    for (const name of NAMES) vi.stubEnv(name, CANARY[name]);
    for (const [name, expected] of Object.entries(EQUALS)) vi.stubEnv(name, expected);
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    await expect(register()).rejects.toThrow(
      /Missing required environment variables: SUPABASE_ANON_KEY/,
    );
  });

  it("AUTH_USE_SUPABASE_OTP not 'true' refuses", () => {
    const wrong = [
      undefined,
      '',
      '   ',
      'false',
      'TRUE',
      'True',
      ' true',
      'true ',
      '1',
      'yes',
    ] as const;
    for (const shape of PROD_SHAPES) {
      for (const value of wrong) {
        const line = errorLine(() =>
          assertRequiredEnv(present({ ...shape, AUTH_USE_SUPABASE_OTP: value })),
        );
        expect(line).toBe('Environment variables must equal: AUTH_USE_SUPABASE_OTP=true');
        if (value && value.trim() !== '' && value.trim() !== '1') expect(line).not.toContain(value);
      }
    }
  });

  it("PREP_REPO not 'supabase' refuses", () => {
    const wrong = [undefined, '', 'memory', 'Supabase', 'supabase ', ' supabase'] as const;
    for (const shape of PROD_SHAPES) {
      for (const value of wrong) {
        const line = errorLine(() => assertRequiredEnv(present({ ...shape, PREP_REPO: value })));
        expect(line).toBe('Environment variables must equal: PREP_REPO=supabase');
        expect(line).not.toContain('AUTH_USE_SUPABASE_OTP');
        expect(line).not.toContain('PPT_REPO');
        if (value === 'memory' || value === 'Supabase') expect(line).not.toContain(value);
      }
    }
  });

  it("PPT_REPO not 'supabase' refuses", () => {
    const wrong = [undefined, '', 'memory', 'Supabase', 'supabase ', ' supabase'] as const;
    for (const shape of PROD_SHAPES) {
      for (const value of wrong) {
        const line = errorLine(() => assertRequiredEnv(present({ ...shape, PPT_REPO: value })));
        expect(line).toBe('Environment variables must equal: PPT_REPO=supabase');
        expect(line).not.toContain('AUTH_USE_SUPABASE_OTP');
        expect(line).not.toContain('PREP_REPO');
        if (value === 'memory' || value === 'Supabase') expect(line).not.toContain(value);
      }
    }
  });

  it('all satisfied passes', async () => {
    const envs = [
      present(),
      { ...CANARY, ...EQUALS },
      { ...CANARY, ...EQUALS, APP_ENV: 'prod' },
      { ...CANARY, ...EQUALS, APP_ENV: 'Staging' },
      { ...CANARY, ...EQUALS, SUPABASE_ANON_KEY: ' anon-key ' },
      { ...CANARY, ...EQUALS, APP_ENV: 'dev', VERCEL_ENV: 'production' },
    ];
    for (const env of envs) expect(() => assertRequiredEnv(env)).not.toThrow();

    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NODE_ENV', 'test');
    for (const name of NAMES) vi.stubEnv(name, CANARY[name]);
    for (const [name, expected] of Object.entries(EQUALS)) vi.stubEnv(name, expected);
    await expect(register()).resolves.toBeUndefined();
  });

  it('staging not blocked', async () => {
    const holes = [
      {},
      { SUPABASE_ANON_KEY: undefined },
      { SUPABASE_ANON_KEY: '' },
      { AUTH_USE_SUPABASE_OTP: 'false' },
      { PREP_REPO: 'memory' },
      { PPT_REPO: 'memory' },
      { AUTH_USE_SUPABASE_OTP: undefined, PREP_REPO: undefined, PPT_REPO: undefined },
    ];
    const nonProd = [
      { APP_ENV: 'staging' },
      { APP_ENV: 'dev' },
      { APP_ENV: 'staging', VERCEL_ENV: 'preview' },
      { APP_ENV: 'dev', NODE_ENV: 'test' },
      { APP_ENV: 'staging', VERCEL_ENV: 'development', NODE_ENV: 'test' },
    ];
    for (const shape of nonProd) {
      for (const hole of holes) {
        expect(() => assertRequiredEnv({ ...hole, ...shape })).not.toThrow();
        expect(() => assertRequiredEnv({ ...CANARY, ...EQUALS, ...hole, ...shape })).not.toThrow();
      }
    }

    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('APP_ENV', 'staging');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    vi.stubEnv('AUTH_USE_SUPABASE_OTP', 'false');
    vi.stubEnv('PREP_REPO', 'memory');
    vi.stubEnv('PPT_REPO', 'memory');
    await expect(register()).resolves.toBeUndefined();
  });

  it('error message contains no env value', () => {
    const secrets = {
      SUPABASE_URL: 'url-sentinel-q3101',
      SUPABASE_ANON_KEY: 'anon-sentinel-q3101',
      SUPABASE_SERVICE_ROLE_KEY: 'role-sentinel-q3101',
      CRON_SECRET: 'cron-sentinel-q3101',
      PPT_DOWNLOAD_SIGN_SECRET: 'sign-sentinel-q3101',
      AUTH_USE_SUPABASE_OTP: 'otp-sentinel-q3101',
      PREP_REPO: 'prep-sentinel-q3101',
      PPT_REPO: 'ppt-sentinel-q3101',
    };
    const text = messageOf(() => assertRequiredEnv({ APP_ENV: 'production', ...secrets }));
    expect(text.split('\n')[0]).toBe(
      'Environment variables must equal: AUTH_USE_SUPABASE_OTP=true, PREP_REPO=supabase, PPT_REPO=supabase',
    );
    for (const value of Object.values(secrets)) expect(text).not.toContain(value);

    const mixed = messageOf(() =>
      assertRequiredEnv({
        APP_ENV: 'production',
        SUPABASE_URL: secrets.SUPABASE_URL,
        SUPABASE_ANON_KEY: '   ',
        SUPABASE_SERVICE_ROLE_KEY: secrets.SUPABASE_SERVICE_ROLE_KEY,
        CRON_SECRET: secrets.CRON_SECRET,
        PPT_DOWNLOAD_SIGN_SECRET: secrets.PPT_DOWNLOAD_SIGN_SECRET,
        AUTH_USE_SUPABASE_OTP: secrets.AUTH_USE_SUPABASE_OTP,
        PREP_REPO: secrets.PREP_REPO,
        PPT_REPO: secrets.PPT_REPO,
      }),
    );
    expect(mixed.split('\n')[0]).toBe(
      'Missing required environment variables: SUPABASE_ANON_KEY; Environment variables must equal: AUTH_USE_SUPABASE_OTP=true, PREP_REPO=supabase, PPT_REPO=supabase',
    );
    for (const value of Object.values(secrets)) expect(mixed).not.toContain(value);
  });
});

function expectProdLine(extra: Record<string, string | undefined>, line: string): void {
  for (const shape of PROD_SHAPES) {
    expect(errorLine(() => assertRequiredEnv(present({ ...shape, ...extra })))).toBe(line);
  }
}

function stubNodeEnv(appEnv: string, extra: Record<string, string>): void {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.stubEnv('APP_ENV', appEnv);
  vi.stubEnv('VERCEL_ENV', appEnv === 'production' ? 'production' : '');
  vi.stubEnv('NODE_ENV', 'test');
  for (const name of NAMES) vi.stubEnv(name, CANARY[name]);
  for (const [name, expected] of Object.entries(EQUALS)) vi.stubEnv(name, expected);
  for (const key of ['LLM_PROVIDER', 'EMBEDDING_PROVIDER', 'LLM_BRIDGE_URL', 'LLM_MODE']) {
    vi.stubEnv(key, '');
  }
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
}

describe('Q32-05 production startup gate', () => {
  it('LLM_PROVIDER bridge refuses', async () => {
    expectProdLine({ LLM_PROVIDER: 'bridge' }, 'Forbidden in production: LLM_PROVIDER');
    stubNodeEnv('production', { LLM_PROVIDER: 'bridge' });
    await expect(register()).rejects.toThrow(/^Forbidden in production: LLM_PROVIDER$/);
  });

  it('LLM_PROVIDER mock refuses', () => {
    expectProdLine({ LLM_PROVIDER: 'mock' }, 'Forbidden in production: LLM_PROVIDER');
  });

  it('EMBEDDING_PROVIDER mock refuses', () => {
    expectProdLine({ EMBEDDING_PROVIDER: 'mock' }, 'Forbidden in production: EMBEDDING_PROVIDER');
  });

  it('EMBEDDING_PROVIDER deepseek refuses', () => {
    const forbidden = 'Forbidden in production: EMBEDDING_PROVIDER';
    const missing =
      'Missing required environment variables: DEEPSEEK_API_KEY; Forbidden in production: EMBEDDING_PROVIDER';
    for (const shape of PROD_SHAPES) {
      for (const key of [undefined, '', '   ', '\n\t'] as const) {
        const line = errorLine(() =>
          assertRequiredEnv(
            present({ ...shape, EMBEDDING_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: key }),
          ),
        );
        expect(line).toBe(missing);
        expect(line).not.toContain('deepseek');
      }
      const presentKey = errorLine(() =>
        assertRequiredEnv(
          present({
            ...shape,
            EMBEDDING_PROVIDER: 'deepseek',
            DEEPSEEK_API_KEY: 'deepseek-sentinel-q3205',
          }),
        ),
      );
      expect(presentKey).toBe(forbidden);
      expect(presentKey).not.toContain('deepseek');
    }
  });

  it('EMBEDDING_PROVIDER bridge refuses', () => {
    expectProdLine({ EMBEDDING_PROVIDER: 'bridge' }, 'Forbidden in production: EMBEDDING_PROVIDER');
  });

  it('non-empty LLM_BRIDGE_URL refuses', () => {
    for (const shape of PROD_SHAPES) {
      for (const url of ['https://bridge-sentinel-q3205.example/jobs', ' ', 'x'] as const) {
        const line = errorLine(() => assertRequiredEnv(present({ ...shape, LLM_BRIDGE_URL: url })));
        expect(line).toBe('Forbidden in production: LLM_BRIDGE_URL');
        expect(line).not.toContain('bridge-sentinel-q3205');
        expect(line).not.toContain('https://');
      }
    }
  });

  it('LLM_MODE mock refuses', () => {
    for (const shape of PROD_SHAPES) {
      const line = errorLine(() => assertRequiredEnv(present({ ...shape, LLM_MODE: 'mock' })));
      expect(line).toBe('Forbidden in production: LLM_MODE');
      expect(line).not.toContain('mock');
    }
  });

  it('LLM_PROVIDER openai missing OPENAI_API_KEY refuses', () => {
    for (const shape of PROD_SHAPES) {
      for (const empty of [undefined, '', '   ', '\n\t'] as const) {
        const line = errorLine(() =>
          assertRequiredEnv(
            present({
              ...shape,
              LLM_PROVIDER: 'openai',
              EMBEDDING_PROVIDER: 'openai',
              OPENAI_API_KEY: empty,
              DEEPSEEK_API_KEY: 'deepseek-sentinel-q3205',
              XAI_API_KEY: 'xai-sentinel-q3205',
            }),
          ),
        );
        expect(line).toBe('Missing required environment variables: OPENAI_API_KEY');
        expect(line).not.toContain('openai');
        expect(line).not.toContain('deepseek-sentinel-q3205');
        expect(line).not.toContain('xai-sentinel-q3205');
        expect(line).not.toContain('XAI_API_KEY');
        expect(line).not.toContain('DEEPSEEK_API_KEY');
      }
    }
  });

  it('LLM_PROVIDER deepseek missing DEEPSEEK_API_KEY refuses', () => {
    for (const shape of PROD_SHAPES) {
      for (const empty of [undefined, '', '   '] as const) {
        const line = errorLine(() =>
          assertRequiredEnv(
            present({
              ...shape,
              LLM_PROVIDER: 'deepseek',
              EMBEDDING_PROVIDER: 'xai',
              DEEPSEEK_API_KEY: empty,
              XAI_API_KEY: 'xai-sentinel-q3205',
            }),
          ),
        );
        expect(line).toBe('Missing required environment variables: DEEPSEEK_API_KEY');
        expect(line).not.toContain('deepseek');
        expect(line).not.toContain('xai-sentinel-q3205');
        expect(line).not.toContain('XAI_API_KEY');
      }
    }
  });

  it('EMBEDDING_PROVIDER openai missing OPENAI_API_KEY refuses', () => {
    for (const shape of PROD_SHAPES) {
      const line = errorLine(() =>
        assertRequiredEnv(
          present({
            ...shape,
            LLM_PROVIDER: 'xai',
            EMBEDDING_PROVIDER: 'openai',
            XAI_API_KEY: 'xai-sentinel-q3205',
          }),
        ),
      );
      expect(line).toBe('Missing required environment variables: OPENAI_API_KEY');
      expect(line).not.toContain('openai');
      expect(line).not.toContain('xai');
      expect(line).not.toContain('XAI_API_KEY');
    }
  });

  it('xai key stays on the existing check and is not reported here', () => {
    for (const shape of PROD_SHAPES) {
      expect(() =>
        assertRequiredEnv(
          present({
            ...shape,
            LLM_PROVIDER: 'xai',
            EMBEDDING_PROVIDER: 'xai',
            XAI_API_KEY: undefined,
          }),
        ),
      ).not.toThrow();
      const line = errorLine(() =>
        assertRequiredEnv(
          present({
            ...shape,
            LLM_PROVIDER: 'xai',
            EMBEDDING_PROVIDER: 'xai',
            LLM_MODE: 'mock',
            XAI_API_KEY: 'xai-sentinel-q3205',
          }),
        ),
      );
      expect(line).toBe('Forbidden in production: LLM_MODE');
      expect(line).not.toContain('XAI_API_KEY');
      expect(line).not.toContain('xai');
      expect(line).not.toContain('xai-sentinel-q3205');
    }
  });

  it('all satisfied passes', async () => {
    const envs = [
      present(),
      present({ LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai' }),
      present({
        LLM_PROVIDER: 'openai',
        EMBEDDING_PROVIDER: 'openai',
        OPENAI_API_KEY: ' openai-key ',
      }),
      present({
        LLM_PROVIDER: 'deepseek',
        EMBEDDING_PROVIDER: 'xai',
        DEEPSEEK_API_KEY: 'deepseek-key',
        LLM_BRIDGE_URL: '',
        LLM_MODE: 'live',
      }),
      present({ EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: 'k', LLM_BRIDGE_URL: undefined }),
    ];
    for (const env of envs) expect(() => assertRequiredEnv(env)).not.toThrow();
    stubNodeEnv('production', { LLM_PROVIDER: 'xai', EMBEDDING_PROVIDER: 'xai' });
    await expect(register()).resolves.toBeUndefined();
  });

  it('staging not blocked', async () => {
    const holes = [
      { LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: 'token-sentinel-q3205' },
      { LLM_PROVIDER: 'mock' },
      { EMBEDDING_PROVIDER: 'mock' },
      { EMBEDDING_PROVIDER: 'deepseek' },
      { EMBEDDING_PROVIDER: 'bridge' },
      { LLM_BRIDGE_URL: 'https://bridge-sentinel-q3205.example/jobs' },
      { LLM_MODE: 'mock' },
      { LLM_PROVIDER: 'openai' },
      { LLM_PROVIDER: 'deepseek', EMBEDDING_PROVIDER: 'openai' },
      {
        LLM_PROVIDER: 'bridge',
        LLM_BRIDGE_TOKEN: 'token-sentinel-q3205',
        EMBEDDING_PROVIDER: 'mock',
        LLM_BRIDGE_URL: 'https://bridge-sentinel-q3205.example/jobs',
        LLM_MODE: 'mock',
      },
    ];
    const nonProd = [
      { APP_ENV: 'staging' },
      { APP_ENV: 'dev' },
      { APP_ENV: 'staging', VERCEL_ENV: 'preview' },
      { APP_ENV: 'dev', NODE_ENV: 'test' },
      { APP_ENV: 'staging', VERCEL_ENV: 'development', NODE_ENV: 'test' },
    ];
    for (const shape of nonProd) {
      for (const hole of holes) {
        expect(() => assertRequiredEnv({ ...hole, ...shape })).not.toThrow();
        expect(() => assertRequiredEnv({ ...CANARY, ...EQUALS, ...hole, ...shape })).not.toThrow();
      }
    }
    stubNodeEnv('staging', {
      LLM_PROVIDER: 'bridge',
      LLM_BRIDGE_TOKEN: 'token-sentinel-q3205',
      EMBEDDING_PROVIDER: 'deepseek',
      LLM_BRIDGE_URL: 'https://bridge-sentinel-q3205.example/jobs',
      LLM_MODE: 'mock',
    });
    await expect(register()).resolves.toBeUndefined();
  });

  it('error message contains no env value', () => {
    const secrets = {
      LLM_BRIDGE_URL: 'https://bridge-sentinel-q3205.example/jobs',
      LLM_BRIDGE_TOKEN: 'token-sentinel-q3205',
      OPENAI_API_KEY: 'openai-sentinel-q3205',
      DEEPSEEK_API_KEY: 'deepseek-sentinel-q3205',
      XAI_API_KEY: 'xai-sentinel-q3205',
      OPENAI_BASE_URL: 'https://openai-sentinel-q3205.example',
      DEEPSEEK_BASE_URL: 'https://deepseek-sentinel-q3205.example',
      LLM_BRIDGE_FALLBACK: 'fallback-sentinel-q3205',
      LLM_BRIDGE_POLL_MS: 'poll-sentinel-q3205',
    };
    const text = messageOf(() =>
      assertRequiredEnv(
        present({
          LLM_PROVIDER: 'bridge',
          EMBEDDING_PROVIDER: 'deepseek',
          LLM_MODE: 'mock',
          ...secrets,
        }),
      ),
    );
    expect(text.split('\n')[0]).toBe(
      'Forbidden in production: LLM_PROVIDER, EMBEDDING_PROVIDER, LLM_BRIDGE_URL, LLM_MODE, LLM_BRIDGE_TOKEN',
    );
    for (const value of Object.values(secrets)) expect(text).not.toContain(value);
    expectNoCanaries(text);
    const line = text.split('\n')[0] ?? '';
    expect(line).not.toContain('bridge');
    expect(line).not.toContain('mock');
    expect(line).not.toContain('deepseek');
  });
});

describe('B-4 bridge token', () => {
  it('production LLM_BRIDGE_TOKEN refuses and does not echo the value', async () => {
    const secret = 'token-sentinel-b4';
    expectProdLine({ LLM_BRIDGE_TOKEN: secret }, 'Forbidden in production: LLM_BRIDGE_TOKEN');
    expectProdLine(
      { LLM_BRIDGE_TOKEN: ` ${secret} ` },
      'Forbidden in production: LLM_BRIDGE_TOKEN',
    );
    const text = messageOf(() => assertRequiredEnv(present({ LLM_BRIDGE_TOKEN: secret })));
    expect(text).not.toContain(secret);
    expect(() => assertRequiredEnv(present({ LLM_BRIDGE_TOKEN: '' }))).not.toThrow();
    expect(() => assertRequiredEnv(present({ LLM_BRIDGE_TOKEN: undefined }))).not.toThrow();
    stubNodeEnv('production', { LLM_BRIDGE_TOKEN: secret });
    await expect(register()).rejects.toThrow(/^Forbidden in production: LLM_BRIDGE_TOKEN$/);
  });

  it('non-prod bridge requires LLM_BRIDGE_TOKEN', async () => {
    const nonProd = [
      { APP_ENV: 'dev' },
      { APP_ENV: 'staging' },
      { APP_ENV: 'dev', VERCEL_ENV: 'preview' },
      { APP_ENV: 'staging', NODE_ENV: 'test' },
    ];
    for (const shape of nonProd) {
      for (const token of [undefined, '', '   ', '\n\t'] as const) {
        const text = messageOf(() =>
          assertRequiredEnv({
            ...shape,
            LLM_PROVIDER: 'bridge',
            LLM_BRIDGE_TOKEN: token,
            XAI_API_KEY: 'xai-sentinel-b4',
          }),
        );
        // 只看错误首行。堆栈含工作树路径，目录名里的 bridge 不能当成产品失败。
        const line = text.split('\n')[0] ?? '';
        expect(line).toBe('Missing required environment variables: LLM_BRIDGE_TOKEN');
        expect(line).not.toContain('xai-sentinel-b4');
        expect(line).not.toContain('bridge');
      }
      expect(() =>
        assertRequiredEnv({ ...shape, LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: 'present-b4' }),
      ).not.toThrow();
      expect(() => assertRequiredEnv({ ...shape, LLM_PROVIDER: 'xai' })).not.toThrow();
      expect(() => assertRequiredEnv({ ...shape, LLM_PROVIDER: 'Bridge' })).not.toThrow();
    }
    stubNodeEnv('dev', { LLM_PROVIDER: 'bridge' });
    await expect(register()).rejects.toThrow(
      /^Missing required environment variables: LLM_BRIDGE_TOKEN$/,
    );
    stubNodeEnv('staging', { LLM_PROVIDER: 'bridge', LLM_BRIDGE_TOKEN: 'present-b4' });
    await expect(register()).resolves.toBeUndefined();
  });
});
