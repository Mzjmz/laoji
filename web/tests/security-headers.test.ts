import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertApiMockingOffInProduction,
  headers,
  type HeaderEnv,
  type SecurityHeader,
} from '../security-headers';

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://abc.supabase.co",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function byKey(env: HeaderEnv): Record<string, string> {
  const rule = headers(env)[0];
  expect(rule?.source).toBe('/:path*');
  return Object.fromEntries((rule?.headers ?? []).map((header) => [header.key, header.value]));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('security response headers', () => {
  it('headers() lists every required header on /:path*', () => {
    const got = byKey({
      NODE_ENV: 'production',
      VERCEL_ENV: 'production',
      SUPABASE_URL: 'https://abc.supabase.co/storage/v1?token=1',
    });
    expect(got).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Strict-Transport-Security': 'max-age=31536000',
      'Content-Security-Policy': PROD_CSP,
    });
    expect(got['Content-Security-Policy']).not.toContain('unsafe-eval');
    expect(got['Content-Security-Policy']).not.toContain('nonce');
  });

  it('adds unsafe-eval only in development and omits HSTS outside production', () => {
    const dev = byKey({ NODE_ENV: 'development', VERCEL_ENV: 'preview' });
    expect(dev['Strict-Transport-Security']).toBeUndefined();
    expect(dev['Content-Security-Policy']).toContain(
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    );
    expect(dev['Content-Security-Policy']).toContain("img-src 'self' data: blob:;");

    const preview = byKey({ NODE_ENV: 'production', VERCEL_ENV: 'preview' });
    expect(preview['Strict-Transport-Security']).toBeUndefined();
    expect(preview['Content-Security-Policy']).not.toContain('unsafe-eval');

    const spaced = byKey({ NODE_ENV: 'production', VERCEL_ENV: 'production ' });
    expect(spaced['Strict-Transport-Security']).toBeUndefined();
  });

  it('puts only the http(s) origin of SUPABASE_URL into img-src', () => {
    const padded = byKey({
      NODE_ENV: 'production',
      SUPABASE_URL: '  https://proj.supabase.co/storage/v1  ',
    });
    expect(padded['Content-Security-Policy']).toContain(
      "img-src 'self' data: blob: https://proj.supabase.co;",
    );
    expect(padded['Content-Security-Policy']).not.toContain('/storage');

    const local = byKey({ SUPABASE_URL: 'http://127.0.0.1:54321' });
    expect(local['Content-Security-Policy']).toContain('http://127.0.0.1:54321');

    for (const raw of [undefined, '', '   ', 'not a url', 'javascript:alert(1)', 'file:///tmp/x']) {
      const csp = byKey({ NODE_ENV: 'production', SUPABASE_URL: raw })['Content-Security-Policy'];
      expect(csp).toContain("img-src 'self' data: blob:;");
      expect(csp).not.toContain('javascript');
      expect(csp).not.toContain('file:');
      expect(csp).not.toContain('null');
    }
  });
});

describe('API mocking guard', () => {
  it('throws when VERCEL_ENV=production and NEXT_PUBLIC_API_MOCKING=enabled', () => {
    expect(() =>
      assertApiMockingOffInProduction({
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_API_MOCKING: 'enabled',
      }),
    ).toThrow('生产环境禁止开启 NEXT_PUBLIC_API_MOCKING');
  });

  it('does not throw outside production or when mocking is not exactly enabled', () => {
    const safe: HeaderEnv[] = [
      { VERCEL_ENV: 'preview', NEXT_PUBLIC_API_MOCKING: 'enabled' },
      { NEXT_PUBLIC_API_MOCKING: 'enabled' },
      { VERCEL_ENV: 'production', NEXT_PUBLIC_API_MOCKING: '' },
      { VERCEL_ENV: 'production' },
      { VERCEL_ENV: 'production', NEXT_PUBLIC_API_MOCKING: 'true' },
      { VERCEL_ENV: 'production ', NEXT_PUBLIC_API_MOCKING: 'enabled' },
    ];
    for (const env of safe) expect(() => assertApiMockingOffInProduction(env)).not.toThrow();
  });

  it('next.config fails to load in production when API mocking is enabled', async () => {
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_API_MOCKING', 'enabled');
    vi.stubEnv('TEST_HOOKS_ENABLED', 'false');
    await expect(import('../next.config')).rejects.toThrow(
      '生产环境禁止开启 NEXT_PUBLIC_API_MOCKING',
    );
  });

  it('next.config headers() is the security header list when mocking is off', async () => {
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('NEXT_PUBLIC_API_MOCKING', 'enabled');
    vi.stubEnv('TEST_HOOKS_ENABLED', 'false');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    const mod = await import('../next.config');
    const rules = await mod.default.headers?.();
    const list = rules?.[0]?.headers ?? [];
    expect(rules?.[0]?.source).toBe('/:path*');
    expect(list.map((header: SecurityHeader) => header.key)).toEqual([
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Permissions-Policy',
      'Content-Security-Policy',
    ]);
    const csp = list.find((header: SecurityHeader) => header.key === 'Content-Security-Policy');
    expect(csp?.value).toBe(PROD_CSP);
    expect(csp?.value).not.toContain('unsafe-eval');
  });
});
