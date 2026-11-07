/**
 * T51-02：staging 模板只放占位，键覆盖环境配置文档，检查脚本拒绝疑似真密钥。
 * 只读仓库文件。临时文件里的 JWT 和 sk- 串是伪造的，不是密钥。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = path.resolve(__dirname, '../..');
const REPO = path.resolve(WEB, '..');
const EXAMPLE = path.join(WEB, '.env.staging.example');
const DOC = path.join(REPO, 'docs/ops/环境配置.md');
const SCRIPT = path.join(REPO, 'scripts/staging/check-env.mjs');
const GITIGNORE = path.join(REPO, '.gitignore');

const ENV_TOKEN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]\b/g;
const ASSIGN = /^\s*(#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/;
const EXTRA_KEYS = [
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
  'PPT_REPO',
  'PREP_REPO',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_URL',
];

const SECRET_TEXT = [
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /(?:^|[^A-Za-z0-9])sk-/,
  /^xai-[A-Za-z0-9]/m,
  /ghp_/,
  /github_pat_/,
  /sb_secret_/,
  /sb_publishable_/,
  /-----BEGIN /,
];

function docKeys(text: string): string[] {
  return [...new Set(text.match(ENV_TOKEN) ?? [])].sort();
}

function activeAssignments(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = ASSIGN.exec(line);
    if (!match || match[1]) continue;
    const key = match[2];
    if (!key) continue;
    let value = (match[3] ?? '').trim();
    if (
      value.length >= 2 &&
      (value.startsWith('"') || value.startsWith("'")) &&
      value.endsWith(value[0] ?? '')
    ) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
  }
  return map;
}

function run(args: string[]) {
  const out = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: REPO,
    windowsHide: true,
  });
  if (out.error) throw out.error;
  return out;
}

function writeTemp(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't51-02-'));
  const file = path.join(dir, 'staging.env');
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

function withoutKey(text: string, key: string): string {
  const line = new RegExp(`^\\s*(?:#\\s*)?(?:export\\s+)?${key}\\s*=`);
  return text
    .split(/\r?\n/)
    .filter((row) => !line.test(row))
    .join('\n');
}

function withValue(text: string, key: string, value: string): string {
  const line = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`);
  return text
    .split(/\r?\n/)
    .map((row) => (line.test(row) ? row.replace(line, `$1${value}`) : row))
    .join('\n');
}

/** Forged compact JWS. Not signed, not a credential. */
function fakeJwt(): string {
  const header = 'eyJhbGciOiJub25lIn0';
  const payload = 'eyJzdWIiOiJ0ZXN0LXN0YWdpbmcifQ';
  const sig = 'a'.repeat(48);
  return `${header}.${payload}.${sig}`;
}

describe('T51-02 staging env template', () => {
  const example = fs.readFileSync(EXAMPLE, 'utf8');
  const keys = docKeys(fs.readFileSync(DOC, 'utf8'));

  it('covers every key in 环境配置.md with placeholders, and APP_ENV=staging', () => {
    expect(keys).toEqual(
      expect.arrayContaining([
        'APP_ENV',
        'AUTH_USE_SUPABASE_OTP',
        'DEEPSEEK_API_KEY',
        'DEEPSEEK_BASE_URL',
        'DEEPSEEK_MODEL_STANDARD',
        'DEEPSEEK_MODEL_STRONG',
        'EMBEDDING_PROVIDER',
        'LLM_BRIDGE_TOKEN',
        'LLM_BRIDGE_URL',
        'LLM_MODE',
        'LLM_PROVIDER',
        'NODE_ENV',
        'OPENAI_API_KEY',
        'OPENAI_BASE_URL',
        'OPENAI_MODEL_STANDARD',
        'OPENAI_MODEL_STRONG',
        'VERCEL_ENV',
        'XAI_API_KEY',
      ]),
    );
    const got = activeAssignments(example);
    const required = [...new Set([...keys, ...EXTRA_KEYS])].sort();
    expect([...got.keys()].sort()).toEqual(required);
    expect(got.get('APP_ENV')).toBe('staging');
    for (const [name, value] of got) {
      if (name === 'APP_ENV') continue;
      expect(value, name).toBe(`<${name}>`);
    }
    for (const pattern of SECRET_TEXT) expect(example).not.toMatch(pattern);
    expect(example).toContain('PREP_REPO / PPT_REPO 说明');
    expect(example).toContain('Q27-09');
    expect(example).toContain('Q28-07');
    expect(example).toContain('Q30-02');
    expect(example).toContain('docs/ops/岗位卡切Supabase.md');
    expect(fs.readFileSync(GITIGNORE, 'utf8')).toMatch(/^!\.env\.staging\.example$/m);
  });

  it('check-env.mjs uses node builtins, accepts the template, and rejects secrets', () => {
    const source = fs.readFileSync(SCRIPT, 'utf8');
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((spec) => spec?.startsWith('node:'))).toBe(true);

    const ok = run([EXAMPLE]);
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe('ok');
    expect(ok.stderr).toBe('');

    const plain = run([writeTemp(withValue(example, 'LLM_PROVIDER', 'xai'))]);
    expect(plain.status).toBe(0);

    const jwt = fakeJwt();
    expect(jwt.length).toBeGreaterThanOrEqual(80);
    const jwtRun = run([writeTemp(withValue(example, 'SUPABASE_ANON_KEY', jwt))]);
    expect(jwtRun.status).not.toBe(0);
    const jwtOut = `${jwtRun.stdout}${jwtRun.stderr}`;
    expect(jwtOut).toContain('suspected secret: SUPABASE_ANON_KEY (jwt)');
    expect(jwtOut).not.toContain(jwt);

    const sk = `sk-${'ab'.repeat(16)}`;
    const skRun = run([writeTemp(withValue(example, 'OPENAI_API_KEY', sk))]);
    expect(skRun.status).not.toBe(0);
    const skOut = `${skRun.stdout}${skRun.stderr}`;
    expect(skOut).toContain('suspected secret: OPENAI_API_KEY (sk-prefix)');
    expect(skOut).not.toContain(sk);

    const xaiRun = run([writeTemp(withValue(example, 'XAI_API_KEY', 'xai-testplaceholder'))]);
    expect(xaiRun.status).not.toBe(0);
    expect(`${xaiRun.stdout}${xaiRun.stderr}`).toContain(
      'suspected secret: XAI_API_KEY (xai-prefix)',
    );
    expect(`${xaiRun.stdout}${xaiRun.stderr}`).not.toContain('xai-testplaceholder');

    const commented = run([writeTemp(`${example}\n# SUPABASE_SERVICE_ROLE_KEY=${jwt}\n`)]);
    expect(commented.status).not.toBe(0);
    expect(`${commented.stdout}${commented.stderr}`).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(`${commented.stdout}${commented.stderr}`).not.toContain(jwt);

    for (const key of ['LLM_BRIDGE_TOKEN', 'SUPABASE_URL', 'PREP_REPO']) {
      const missing = run([writeTemp(withoutKey(example, key))]);
      expect(missing.status, key).not.toBe(0);
      expect(`${missing.stdout}${missing.stderr}`).toContain(key);
    }

    const dev = run([writeTemp(withValue(example, 'APP_ENV', 'dev'))]);
    expect(dev.status).not.toBe(0);
    expect(`${dev.stdout}${dev.stderr}`).toContain('APP_ENV must be staging');
    expect(`${dev.stdout}${dev.stderr}`).not.toContain('dev');
  });
});

describe('T73-02 real local staging env', () => {
  const example = fs.readFileSync(EXAMPLE, 'utf8');
  const anon = 'sb_publishable_TESTONLY';
  const role = 'sb_secret_TESTONLY';

  function writeTempNamed(body: string, name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't73-02-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, body, 'utf8');
    return file;
  }

  function filled(): string {
    return withValue(
      withValue(example, 'SUPABASE_ANON_KEY', anon),
      'SUPABASE_SERVICE_ROLE_KEY',
      role,
    );
  }

  function output(args: string[]) {
    const result = run(args);
    return { result, out: `${result.stdout}${result.stderr}` };
  }

  it('template mode still rejects sb_secret_ and sb_publishable_', () => {
    const { result, out } = output([writeTemp(filled())]);
    expect(result.status).not.toBe(0);
    expect(out).toContain('suspected secret: SUPABASE_ANON_KEY (key-prefix)');
    expect(out).toContain('suspected secret: SUPABASE_SERVICE_ROLE_KEY (key-prefix)');
    expect(out).not.toContain('wrong prefix');
    expect(out).not.toContain(anon);
    expect(out).not.toContain(role);
  });

  it('default file path stays template mode', () => {
    const def = run([]);
    expect(def.status).toBe(0);
    expect(def.stdout.trim()).toBe('ok');
    expect(def.stderr).toBe('');

    const { result, out } = output([writeTempNamed(example, '.env.staging.local')]);
    expect(result.status).not.toBe(0);
    expect(out).toContain('wrong prefix: SUPABASE_ANON_KEY (publishable-or-jwt)');
    expect(out).toContain('wrong prefix: SUPABASE_SERVICE_ROLE_KEY (secret-or-jwt)');
    expect(out).not.toContain('<SUPABASE_ANON_KEY>');
    expect(out).not.toContain('<SUPABASE_SERVICE_ROLE_KEY>');
  });

  it('real mode accepts the correct prefixes and a legacy JWT', () => {
    const ok = run([writeTempNamed(filled(), '.env.staging.local')]);
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe('ok');
    expect(ok.stderr).toBe('');

    const jwt = fakeJwt();
    const jwtBody = withValue(
      withValue(example, 'SUPABASE_ANON_KEY', jwt),
      'SUPABASE_SERVICE_ROLE_KEY',
      jwt,
    );
    const jwtRun = run([writeTempNamed(jwtBody, '.env.staging.local')]);
    expect(jwtRun.status).toBe(0);
    expect(`${jwtRun.stdout}${jwtRun.stderr}`).not.toContain(jwt);
  });

  it('real mode rejects swapped prefixes, the placeholder, and an sk- value', () => {
    const swapped = withValue(
      withValue(example, 'SUPABASE_ANON_KEY', role),
      'SUPABASE_SERVICE_ROLE_KEY',
      anon,
    );
    const swap = output([writeTempNamed(swapped, '.env.staging.local')]);
    expect(swap.result.status).not.toBe(0);
    expect(swap.out).toContain('wrong prefix: SUPABASE_ANON_KEY (publishable-or-jwt)');
    expect(swap.out).toContain('wrong prefix: SUPABASE_SERVICE_ROLE_KEY (secret-or-jwt)');
    expect(swap.out).not.toContain('suspected secret: SUPABASE_ANON_KEY');
    expect(swap.out).not.toContain('suspected secret: SUPABASE_SERVICE_ROLE_KEY');
    expect(swap.out).not.toContain(anon);
    expect(swap.out).not.toContain(role);

    const paste = output([
      writeTempNamed(
        withValue(filled(), 'SUPABASE_ANON_KEY', '__PASTE_HERE__'),
        '.env.staging.local',
      ),
    ]);
    expect(paste.result.status).not.toBe(0);
    expect(paste.out).toContain('missing: SUPABASE_ANON_KEY');
    expect(paste.out).not.toContain('wrong prefix: SUPABASE_ANON_KEY');
    expect(paste.out).not.toContain('__PASTE_HERE__');

    const sk = `sk-${'ab'.repeat(16)}`;
    const skRun = output([
      writeTempNamed(withValue(filled(), 'OPENAI_API_KEY', sk), '.env.staging.local'),
    ]);
    expect(skRun.result.status).not.toBe(0);
    expect(skRun.out).toContain('suspected secret: OPENAI_API_KEY (sk-prefix)');
    expect(skRun.out).not.toContain(sk);
  });
});
