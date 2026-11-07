#!/usr/bin/env node
/** Read-only SQL vs Supabase HTTP lanes. Never prints keys or starts Docker. */
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const HTTP_GAP = 'HTTP 适配器未验证：缺 Auth/PostgREST/Storage';
const API = 55321;
const SQL = 54329;
const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);
const PG = new Set(['54329', '5432', '55322']);
const PROBES = [
  ['auth', '/auth/v1/health'],
  ['postgrest', '/rest/v1/'],
  ['storage', '/storage/v1/status'],
];

export function classifySql(target = {}) {
  const host = target.host ?? '127.0.0.1';
  const port = Number(target.port ?? SQL);
  return host === '127.0.0.1' && port === SQL
    ? { ok: true, host, port }
    : { ok: false, reason: 'target' };
}

export function classifyHttp(env, apiPort = API) {
  const url = (env.SUPABASE_URL ?? '').trim();
  const anon = (env.SUPABASE_ANON_KEY ?? '').trim();
  const service = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !anon || !service) return { ok: false, reason: 'missing' };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'parse' };
  }
  if (parsed.username || parsed.password) return { ok: false, reason: 'userinfo' };
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (!LOCAL.has(parsed.hostname)) return { ok: false, reason: 'non-local' };
  if ((parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) {
    return { ok: false, reason: 'path' };
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (PG.has(port)) return { ok: false, reason: 'postgres-port' };
  if (port !== String(apiPort)) return { ok: false, reason: 'port' };
  return { ok: true, origin: parsed.origin };
}

async function opened(connect, host, port) {
  try {
    return (await connect(host, port)) === true;
  } catch {
    return false;
  }
}

/** @param {NodeJS.ProcessEnv} env @param {{ mode?: string, target?: { host?: string, port?: number }, apiPort?: number, connect: Function, fetch: Function }} options */
export async function runLane(env, options) {
  if (options.mode !== 'http') {
    const gate = classifySql(options.target);
    const up = gate.ok ? await opened(options.connect, gate.host, gate.port) : false;
    const api = await opened(options.connect, '127.0.0.1', API);
    const sql = up ? 'pass 127.0.0.1:54329' : gate.ok ? 'fail unreachable' : 'fail target';
    const tail = api ? 'HTTP: 55321 在听。本命令未验证 Auth、PostgREST、Storage。' : HTTP_GAP;
    const text = [
      'lane: sql',
      `sql: ${sql}`,
      'SQL: 127.0.0.1:54329 只读连通。覆盖 laoji-testdb。不覆盖 Auth、PostgREST、Storage。',
      'Auth: 未探测',
      'PostgREST: 未探测',
      'Storage: 未探测',
      tail,
    ].join('\n');
    return { code: up ? 0 : 1, text: `${text}\n` };
  }
  const gate = classifyHttp(env, options.apiPort);
  if (!gate.ok) return { code: 1, text: `lane: http\nhttp: fail ${gate.reason}\n` };
  const lines = ['lane: http'];
  let code = 0;
  for (const [name, suffix] of PROBES) {
    let status = 0;
    try {
      status = await options.fetch(`${gate.origin}${suffix}`);
    } catch {
      status = 0;
    }
    if (status !== 200) code = 1;
    lines.push(`${name}: ${status === 200 ? 'pass' : 'fail unreachable'}`);
  }
  lines.push('SQL: 本命令不探测 54329。', 'tests/db: 未执行');
  return { code, text: `${lines.join('\n')}\n` };
}

function tcp(host, port) {
  return new Promise((resolve) => {
    if (host !== '127.0.0.1' || (port !== SQL && port !== API)) {
      resolve(false);
      return;
    }
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 2000);
    const finish = (ok) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** Legacy JWT: three base64url segments, first starts with eyJ. Never logs the key. */
export function isLegacyJwt(key) {
  return /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key);
}

/** @param {string} url @param {NodeJS.ProcessEnv} env @returns {Record<string, string>} */
export function probeHeaders(url, env) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (url.endsWith('/auth/v1/health')) return headers;
  const key = (env.SUPABASE_ANON_KEY ?? '').trim();
  if (!key) return headers;
  headers.apikey = key;
  if (isLegacyJwt(key)) headers.Authorization = `Bearer ${key}`;
  return headers;
}

export function realFetch(url, env) {
  if (
    !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):55321\/(auth\/v1\/health|rest\/v1\/|storage\/v1\/status)$/.test(
      url,
    )
  ) {
    return Promise.reject(new Error('fetch'));
  }
  const headers = probeHeaders(url, env);
  return new Promise((resolve) => {
    const req = http.get(url, { headers, timeout: 3000 }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(0);
    });
    req.on('error', () => resolve(0));
  });
}

function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

async function main(argv, env) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write('usage: node scripts/ops/db-lane.mjs [--sql|--http]\n');
    return 0;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== '--sql' && args[0] !== '--http')) {
    process.stdout.write('lane: fail\n');
    return 2;
  }
  const result = await runLane(env, {
    mode: args[0] === '--http' ? 'http' : 'sql',
    connect: tcp,
    fetch: (url) => realFetch(url, env),
  });
  process.stdout.write(result.text);
  return result.code;
}

if (ranAsCli()) {
  main(process.argv, process.env)
    .then((code) => process.exit(code))
    .catch(() => {
      process.stdout.write('lane: fail\n');
      process.exit(1);
    });
}
