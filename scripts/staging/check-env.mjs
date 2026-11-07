#!/usr/bin/env node
/**
 * Staging env check. Node built-ins only.
 * Usage: node scripts/staging/check-env.mjs [env-file]
 * Default file: web/.env.staging.example
 *
 * Requires every key named in docs/ops/环境配置.md, plus PREP_REPO, PPT_REPO,
 * and the startup names SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
 * CRON_SECRET, PPT_DOWNLOAD_SIGN_SECRET. APP_ENV must be exactly staging.
 * Rejects suspected real secrets (long JWT, sk- prefix, and similar prefixes).
 *
 * Real mode is automatic when the file name ends with .local. There is no flag.
 * The default file and any other name stay in template mode. In real mode,
 * SUPABASE_ANON_KEY must start with sb_publishable_ or be a legacy JWT, and
 * SUPABASE_SERVICE_ROLE_KEY must start with sb_secret_ or be a legacy JWT.
 * Those prefixes and a legacy JWT are not suspected secrets on those two keys.
 * sb_secret_ in SUPABASE_ANON_KEY is a wrong prefix. __PASTE_HERE__ is missing.
 * sk-, xai-, ghp_, github_pat_, private-key, and AKIA still apply to every key.
 * Messages name the key and the kind of problem. They do not print values.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '../..');
const DOC = path.join(REPO, 'docs/ops/环境配置.md');
const DEFAULT_ENV = path.join(REPO, 'web/.env.staging.example');

/** Underscore, and a letter or digit after it, so OPENAI_* is not a key. */
const ENV_TOKEN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]\b/g;
const ASSIGN = /^\s*(#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const MIN_JWT = 80;
const PASTE_HERE = '__PASTE_HERE__';
/** Real-mode form for the two Supabase keys. kind is a message token, never a value. */
const REAL_PREFIX = {
  SUPABASE_ANON_KEY: { prefix: 'sb_publishable_', kind: 'publishable-or-jwt' },
  SUPABASE_SERVICE_ROLE_KEY: { prefix: 'sb_secret_', kind: 'secret-or-jwt' },
};

/** Not in 环境配置.md. Staging still has to declare them. */
const EXTRA_KEYS = [
  'CRON_SECRET',
  'PPT_DOWNLOAD_SIGN_SECRET',
  'PPT_REPO',
  'PREP_REPO',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_URL',
];

export function keysInDoc(text) {
  return [...new Set(text.match(ENV_TOKEN) ?? [])].sort();
}

export function requiredKeyList(docText) {
  return [...new Set([...keysInDoc(docText), ...EXTRA_KEYS])].sort();
}

function unquote(raw) {
  const value = raw.trim();
  if (value.length >= 2) {
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) return value.slice(1, -1);
  }
  return value;
}

/** Null when the value is not a suspected secret. Never returns the value. */
export function secretKind(value) {
  if (value.includes('-----BEGIN ') && value.includes('PRIVATE KEY-----')) return 'private-key';
  if (/(?:^|[^A-Za-z0-9])sk-/.test(value)) return 'sk-prefix';
  if (/^xai-[A-Za-z0-9]/.test(value)) return 'xai-prefix';
  if (/^(?:ghp_|github_pat_|sb_secret_|sb_publishable_|AKIA[0-9A-Z])/.test(value)) {
    return 'key-prefix';
  }
  JWT.lastIndex = 0;
  for (const match of value.matchAll(JWT)) {
    if (match[0].length >= MIN_JWT) return 'jwt';
  }
  JWT.lastIndex = 0;
  return null;
}

/** True when the file name ends with .local. That selects real mode. No flag. */
export function isRealEnvFile(file) {
  return path.basename(String(file)).endsWith('.local');
}

function hasLegacyJwt(value) {
  const re = new RegExp(JWT.source, 'g');
  for (const match of value.matchAll(re)) {
    if (match[0].length >= MIN_JWT) return true;
  }
  return false;
}

/**
 * Template mode is secretKind unchanged.
 * Real mode does not report sb_secret_, sb_publishable_, or a legacy JWT
 * as a suspected secret on the two Supabase keys.
 */
function suspectedKind(value, key, real) {
  const kind = secretKind(value);
  if (!kind || !real || !REAL_PREFIX[key]) return kind;
  if (kind === 'jwt') return null;
  if (kind === 'key-prefix' && /^(?:sb_secret_|sb_publishable_)/.test(value)) return null;
  return kind;
}

function prefixProblem(key, value) {
  const rule = REAL_PREFIX[key];
  if (!rule) return null;
  if (value.startsWith(rule.prefix) || hasLegacyJwt(value)) return null;
  return `wrong prefix: ${key} (${rule.kind})`;
}

function assignments(text, real = false) {
  const active = new Map();
  const suspected = [];
  const seenSecret = new Set();
  for (const line of text.split(/\r?\n/)) {
    const match = ASSIGN.exec(line);
    if (!match) continue;
    const commented = Boolean(match[1]);
    const key = match[2];
    const value = unquote(match[3] ?? '');
    if (!commented) active.set(key, value);
    const kind = suspectedKind(value, key, real);
    if (kind && !seenSecret.has(key)) {
      seenSecret.add(key);
      suspected.push(`suspected secret: ${key} (${kind})`);
    }
  }
  return { active, suspected };
}

/**
 * @param {string} text env file text
 * @param {readonly string[]} required sorted or unsorted key names
 * @param {boolean} [real] true for a file name that ends with .local
 * @returns {string[]} problems. Empty means the file passes.
 */
export function checkEnvText(text, required, real = false) {
  const { active, suspected } = assignments(text, real);
  const missing = [...required].filter((key) => {
    const value = active.get(key);
    if (value === undefined || value.trim() === '') return true;
    return real && value === PASTE_HERE;
  });
  const problems = [];
  if (missing.length > 0) problems.push(`missing: ${[...missing].sort().join(', ')}`);
  if (active.has('APP_ENV') && active.get('APP_ENV') !== 'staging') {
    problems.push('APP_ENV must be staging');
  }
  if (real) {
    for (const key of Object.keys(REAL_PREFIX).sort()) {
      const value = active.get(key);
      if (value === undefined || value.trim() === '' || value === PASTE_HERE) continue;
      const problem = prefixProblem(key, value);
      if (problem) problems.push(problem);
    }
  }
  problems.push(...suspected);
  return problems;
}

export function checkEnvFile(file, docPath = DOC) {
  const doc = fs.readFileSync(docPath, 'utf8');
  const required = requiredKeyList(doc);
  if (required.length < 10) return ['env doc returned too few keys'];
  const text = fs.readFileSync(file, 'utf8');
  return checkEnvText(text, required, isRealEnvFile(file));
}

function ranAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length > 1 || args.includes('-h') || args.includes('--help')) {
    console.error('usage: node scripts/staging/check-env.mjs [env-file]');
    return 2;
  }
  const file = args[0] ? path.resolve(args[0]) : DEFAULT_ENV;
  let problems;
  try {
    problems = checkEnvFile(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'check failed';
    console.error(message);
    return 2;
  }
  if (problems.length > 0) {
    for (const line of problems) console.error(line);
    return 1;
  }
  console.log('ok');
  return 0;
}

if (ranAsCli()) process.exit(main(process.argv));
