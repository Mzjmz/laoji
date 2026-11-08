#!/usr/bin/env node
/**
 * Compare APP_ENV with system_config.app_env. Read-only GET, Node built-ins only.
 * Host allowlist is classifyHttp from db-lane.mjs (localhost or 127.0.0.1, port 55321).
 * Never prints keys, never writes a row, never follows a redirect.
 * Usage: node scripts/ops/app-env-drift.mjs
 */
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyHttp, isLegacyJwt } from './db-lane.mjs';

const READ_PATH = '/rest/v1/system_config?key=eq.app_env&select=value';
const ALLOWED =
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):55321\/rest\/v1\/system_config\?key=eq\.app_env&select=value$/;
const VALUE = /^[A-Za-z0-9_-]{1,32}$/;

function fail(reason) {
  return { code: 1, text: `app-env-drift: fail ${reason}\n` };
}

/** @param {NodeJS.ProcessEnv} env */
function gate(env) {
  const service = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!service || /[\r\n]/.test(service)) return { ok: false, reason: 'missing' };
  return classifyHttp({
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_ANON_KEY: 'present',
    SUPABASE_SERVICE_ROLE_KEY: 'present',
  });
}

/** @param {NodeJS.ProcessEnv} env @returns {Record<string, string> | null} */
function serviceHeaders(env) {
  const key = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!key || /[\r\n]/.test(key)) return null;
  /** @type {Record<string, string>} */
  const headers = { apikey: key, Accept: 'application/json' };
  if (isLegacyJwt(key)) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/** @param {NodeJS.ProcessEnv} env */
function secretValues(env) {
  const found = [];
  for (const name of ['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY']) {
    const value = (env[name] ?? '').trim();
    if (value.length >= 8) found.push(value);
  }
  return found;
}

/** @param {string | undefined} value @param {string[]} secrets */
function show(value, secrets) {
  if (value === undefined) return 'missing';
  if (!VALUE.test(value) || secrets.some((secret) => value.includes(secret))) return 'invalid';
  return value;
}

/** @param {string} text @param {string[]} secrets */
function scrub(text, secrets) {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join('invalid');
  return out;
}

/**
 * @param {number} status
 * @param {string} body
 * @returns {{ ok: true, value: string | undefined } | { ok: false }}
 */
function parseRow(status, body) {
  if (status !== 200) return { ok: false };
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed)) return { ok: false };
  if (parsed.length === 0) return { ok: true, value: undefined };
  if (parsed.length !== 1 || !parsed[0] || typeof parsed[0] !== 'object') return { ok: false };
  const value = /** @type {{ value?: unknown }} */ (parsed[0]).value;
  if (value === null || value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false };
  return { ok: true, value };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {(url: string, init: { method: 'GET', headers: Record<string, string>, redirect: 'error' }) => Promise<{ status: number, body: string }>} fetchImpl
 */
export async function runDrift(env, fetchImpl) {
  const secrets = secretValues(env);
  const checked = gate(env);
  if (!checked.ok || !checked.origin) return fail(checked.reason ?? 'missing');
  const url = `${checked.origin}${READ_PATH}`;
  if (!ALLOWED.test(url)) return fail('non-local');
  const headers = serviceHeaders(env);
  if (!headers) return fail('missing');
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error' });
  } catch {
    return fail('unreachable');
  }
  const row = parseRow(response?.status ?? 0, response?.body ?? '');
  if (!row.ok) return fail('http');
  const proc = env.APP_ENV;
  const db = row.value;
  const same = typeof db === 'string' && (proc === db || (proc === undefined && db === 'production'));
  const text = `APP_ENV: ${show(proc, secrets)}\napp_env: ${show(db, secrets)}\n`;
  return { code: same ? 0 : 1, text: scrub(text, secrets) };
}

/** @param {string} url @param {{ method?: string, headers?: Record<string, string> }} init */
export function realFetch(url, init) {
  if (!ALLOWED.test(url) || init?.method !== 'GET' || !init.headers) {
    return Promise.reject(new Error('fetch'));
  }
  for (const value of Object.values(init.headers)) {
    if (typeof value !== 'string' || /[\r\n]/.test(value)) return Promise.reject(new Error('fetch'));
  }
  const lib = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const failFetch = () => {
      if (settled) return;
      settled = true;
      reject(new Error('fetch'));
    };
    const req = lib.request(url, { method: 'GET', headers: init.headers, timeout: 3000 }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) {
          req.destroy();
          failFetch();
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', failFetch);
    });
    req.on('timeout', () => {
      req.destroy();
      failFetch();
    });
    req.on('error', failFetch);
    req.end();
  });
}

function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env */
async function main(argv, env) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write('usage: node scripts/ops/app-env-drift.mjs\n');
    return 0;
  }
  if (args.length > 0) {
    process.stdout.write('app-env-drift: fail\n');
    return 2;
  }
  const result = await runDrift(env, (url, init) => realFetch(url, init));
  process.stdout.write(result.text);
  return result.code;
}

if (ranAsCli()) {
  main(process.argv, process.env)
    .then((code) => process.exit(code))
    .catch(() => {
      process.stdout.write('app-env-drift: fail\n');
      process.exit(1);
    });
}
