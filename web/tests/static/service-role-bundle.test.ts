/**
 * AC-G-6: web/.next/static must not contain a service_role JWT or key,
 * or a direct *.supabase.co call. The committed fixture is supposed to fail that scan.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanDir, scanText, type BundleRule } from '../../../scripts/check-no-service-role.mjs';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/check-no-service-role.mjs');
const FIXTURE_DIR = path.resolve(__dirname, 'fixtures/acg6-service-role');

function token(payload: string): string {
  const enc = (value: string) => Buffer.from(value).toString('base64url');
  return `${enc('{"alg":"none","typ":"JWT"}')}.${enc(payload)}.not-a-real-signature`;
}

function rules(text: string): BundleRule[] {
  return scanText('inline.js', text).map((hit) => hit.rule);
}

function runCli(args: string[]) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: REPO,
    windowsHide: true,
    env,
    timeout: 15000,
  });
}

describe('AC-G-6 client bundle scan', () => {
  it('AC-G-6 failing fixture: a fake service_role JWT and a direct supabase.co call fail the scan', () => {
    const text = fs.readFileSync(path.join(FIXTURE_DIR, 'hit.js'), 'utf8');
    expect(text).toContain('not-a-real-signature');
    expect(text).toContain('https://fake-project.supabase.co/rest/v1/rpc/quota_reserve');
    expect(text.includes('service_role')).toBe(false);
    const hits = scanDir(FIXTURE_DIR);
    expect(hits.map((hit) => `${hit.file} ${hit.rule}`).sort()).toEqual([
      'hit.js service-role-jwt',
      'hit.js service-role-key',
      'hit.js supabase-call',
    ]);
    const payload = JSON.parse(
      Buffer.from(
        text.match(/eyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\./)?.[1] ?? '',
        'base64url',
      ).toString('utf8'),
    ) as { iss?: string; ref?: string; role?: string };
    expect(payload).toEqual({
      role: 'service_role',
      iss: 'fixture-not-a-real-key',
      ref: 'not-a-project',
    });
    const cli = runCli([FIXTURE_DIR]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain('hit.js:');
    expect(cli.stdout).toContain('service-role-jwt');
    expect(cli.stdout).toContain('supabase-call');
    expect(cli.stdout).toContain('service-role-key');
  });

  it('flags a service_role JWT, a key name, and a direct supabase.co call', () => {
    const jwt = token('{"role":"service_role","iss":"fixture-not-a-real-key"}');
    expect(jwt.includes('service_role')).toBe(false);
    expect(rules(`void ${JSON.stringify(jwt)};\n`)).toEqual(['service-role-jwt']);
    expect(rules("void 'SUPABASE_SERVICE_ROLE_KEY';\n")).toEqual(['service-role-key']);
    expect(rules("void 'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY';\n")).toEqual(['service-role-key']);
    expect(rules("void 'service_role';\n")).toEqual(['service-role-key']);
    expect(rules("fetch('https://fake-project.supabase.co/rest/v1/x');\n")).toEqual([
      'supabase-call',
    ]);
    expect(
      rules("fetch('https://fake-project.supabase.co/storage/v1/object/sign/ppt/a');\n"),
    ).toEqual(['supabase-call']);
  });

  it('allows an anon JWT, /api/v1, and a signed storage download navigation', () => {
    const anon = token('{"role":"anon","iss":"fixture-not-a-real-key"}');
    expect(rules(`void ${JSON.stringify(anon)};\nfetch('/api/v1/me');\n`)).toEqual([]);
    expect(
      rules(
        "location.href = 'https://fake-project.supabase.co/storage/v1/object/sign/ppt/a?token=fake';\n",
      ),
    ).toEqual([]);
    expect(
      rules(
        "location.href = 'https://fake-project.supabase.co:443/storage/v1/object/sign/ppt/a';\n",
      ),
    ).toEqual([]);
    expect(rules("const host = 'notsupabase.co';\nvoid 'NEXT_PUBLIC_API_BASE';\n")).toEqual([]);
  });

  it('ignores non-text assets and fails when the bundle directory is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acg6-scan-'));
    try {
      fs.writeFileSync(path.join(dir, 'ok.js'), "fetch('/api/v1/me');\n");
      fs.writeFileSync(
        path.join(dir, 'leaked.png'),
        token('{"role":"service_role","iss":"fixture-not-a-real-key"}'),
      );
      expect(scanDir(dir)).toEqual([]);
      const clean = runCli([dir]);
      expect(clean.status).toBe(0);
      expect(clean.stdout).toContain('client bundle scan passed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const missing = runCli([path.join(os.tmpdir(), 'acg6-scan-missing', 'static')]);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('missing client bundle directory');
  });
});
