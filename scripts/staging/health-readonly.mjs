#!/usr/bin/env node
/** Staging read-only health. APP_ENV=staging, https://<ref>.supabase.co, no production markers. Does not relax scripts/ops/health-check.mjs. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KEY_TABLES, compareHeads } from '../ops/health-check.mjs';

const REF = /^[a-z0-9]{20}$/;
const URL_HOST = /^([a-z0-9]{20})\.supabase\.co$/;
const POOL = /^aws-\d+-([a-z0-9-]+)\.pooler\.supabase\.com$/;
const MARKER = /production|\/\/prod[.-]/i;
const WRITE = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/i;
const SESSION = 'set session characteristics as transaction read only;';
const PSQL = ['-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t', '--no-password'];
const VERSION_SQL = "select 'version:' || version from supabase_migrations.schema_migrations order by version;";
const EXTRA_SQL = [
  "select 'app_env:' || coalesce((select value #>> '{}' from public.system_config where key = 'app_env'), 'missing');",
  "select 'avatars:' || coalesce((select case when public then 'public' else 'private' end from storage.buckets where id = 'avatars'), 'missing');",
  "select 'pg_cron_available:' || count(*)::text from pg_available_extensions where name = 'pg_cron';",
  "select 'pg_cron_installed:' || count(*)::text from pg_extension where extname = 'pg_cron';",
  "select case when to_regclass('cron.job') is null then 'cron_job:absent' else coalesce((select 'cron_job:' || jobname || ':' || schedule from cron.job where jobname = 'quota_release_expired' limit 1), 'cron_job:missing') end;",
];
const TABLE_SQL = /^select 'table:([a-z_]+)' from \(\(select 1 from public\.\1 limit 0\) union all select 1\) as probe limit 1;$/;
const FIXED = new Set([SESSION, 'begin;', 'set local transaction_read_only = on;', VERSION_SQL, ...EXTRA_SQL, 'rollback;']);
/** Boss 2026-11-07 16:36: 0001–0017 and 0021. Not 0018, 0019, 0020, 0022. */
export const APPROVED = Object.freeze('0001,0002,0003,0004,0005,0006,0007,0008,0009,0010,0011,0012,0013,0014,0015,0016,0017,0021'.split(','));
export { KEY_TABLES };
const headerSafe = (value) => typeof value === 'string' && value.length > 0 && !/[\r\n]/.test(value);
function stagingUrl(raw) {
  const url = (() => { try { return new URL(String(raw ?? '')); } catch { return null; } })();
  if (!url || url.username || url.password || url.protocol !== 'https:' || url.port) return { ok: false, reason: 'bad-url' };
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return { ok: false, reason: 'bad-url' };
  const host = URL_HOST.exec(url.hostname);
  return host ? { ok: true, origin: url.origin, ref: host[1] } : { ok: false, reason: 'bad-url' };
}
function dbAllowed(env, ref) {
  const host = env.SUPABASE_DB_HOST ?? '';
  const user = env.SUPABASE_DB_USER ?? '';
  const port = Number(env.SUPABASE_DB_PORT);
  const pool = POOL.test(host);
  if ((!pool && host !== `db.${ref}.supabase.co`) || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (!/^[a-z0-9_]+$/.test(env.SUPABASE_DB_NAME ?? '')) return false;
  return pool ? user === `postgres.${ref}` : user === 'postgres' || user === `postgres.${ref}`;
}
export function refuseReason(env) {
  if (env.VERCEL_ENV === 'production') return 'VERCEL_ENV=production';
  if (env.APP_ENV === 'production' || env.APP_ENV === 'prod') return 'APP_ENV=production';
  if (env.APP_ENV !== 'staging') return 'APP_ENV-not-staging';
  const blob = [env.SUPABASE_URL ?? '', env.SUPABASE_DB_HOST ?? '', env.SUPABASE_DB_USER ?? ''].join('\n');
  if (MARKER.test(blob)) return 'production-marker';
  const prod = env.PROD_PROJECT_REF ?? '';
  if (REF.test(prod) && blob.toLowerCase().includes(prod.toLowerCase())) return 'PROD_PROJECT_REF';
  const url = stagingUrl(env.SUPABASE_URL ?? '');
  if (!url.ok) return url.reason;
  return dbAllowed(env, url.ref) ? null : 'bad-db-host';
}
export function assertReadOnly(sql) {
  const lines = sql.split('\n').filter((line) => line.length > 0);
  if (lines[0] !== SESSION || lines[1] !== 'begin;' || lines.at(-1) !== 'rollback;') throw new Error('sql');
  for (const line of lines) if (!FIXED.has(line) && !TABLE_SQL.test(line)) throw new Error('sql');
  if (WRITE.test(sql)) throw new Error('sql');
}
export function readOnlySql(tables) {
  const lines = [SESSION, 'begin;', 'set local transaction_read_only = on;', VERSION_SQL];
  for (const table of tables) {
    if (!/^[a-z_]+$/.test(table)) throw new Error('sql');
    lines.push(`select 'table:${table}' from ((select 1 from public.${table} limit 0) union all select 1) as probe limit 1;`);
  }
  lines.push(...EXTRA_SQL, 'rollback;');
  const sql = `${lines.join('\n')}\n`;
  assertReadOnly(sql);
  return sql;
}
export function parseProbe(stdout) {
  const versions = [], tables = [], got = {};
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === 'SET' || line === 'BEGIN' || line === 'ROLLBACK') continue;
    let match = /^version:([0-9]{4}(?:_[a-z0-9_]+)?)$/.exec(line);
    if (match) { versions.push(match[1]); continue; }
    match = /^table:([a-z_]+)$/.exec(line);
    if (match) { tables.push(match[1]); continue; }
    match = /^(app_env|avatars|pg_cron_available|pg_cron_installed|cron_job):(.*)$/.exec(line);
    if (!match) return { ok: false };
    got[match[1]] = match[2];
  }
  return { ok: true, versions, tables, got };
}
function tableLine(found) {
  if (found.some((name) => !KEY_TABLES.includes(name))) return 'fail extra';
  const missing = KEY_TABLES.filter((name) => !found.includes(name));
  return missing.length > 0 ? `fail ${missing[0]}` : `pass ${KEY_TABLES.join(',')}`;
}
function cronLine(got) {
  if (got.pg_cron_available === '0' || got.cron_job === 'absent') return 'unavailable';
  const ok = got.pg_cron_available === '1' && got.pg_cron_installed === '1' && got.cron_job === 'quota_release_expired:*/5 * * * *';
  return ok ? 'pass' : 'fail';
}
function render(state, code) {
  const keys = ['url', 'url-shape', 'db-shape', 'region', 'auth-health', 'db', 'migrations', 'tables', 'app-env', 'avatars', 'pg-cron'];
  const lines = [`mode: ${state.mode}`, `env: ${state.env}`, ...keys.filter((key) => state[key]).map((key) => `${key}: ${state[key]}`)];
  lines.push(`health-readonly: ${code === 0 ? 'pass' : 'fail'}`);
  return { code, text: `${lines.join('\n')}\n` };
}
export function dockerArgs(env) {
  const host = env.SUPABASE_DB_HOST ?? '';
  const port = env.SUPABASE_DB_PORT ?? '';
  const user = env.SUPABASE_DB_USER ?? '';
  const name = env.SUPABASE_DB_NAME ?? '';
  if (!/^[a-z0-9.-]+$/.test(host) || !/^\d{2,5}$/.test(port)) return null;
  if (!/^[a-z0-9.]+$/.test(user) || !/^[a-z0-9_]+$/.test(name)) return null;
  const info = `host=${host} port=${port} user=${user} dbname=${name} sslmode=require`;
  if (/password=/i.test(info)) return null;
  return ['exec', '-i', '-e', 'PGCONNECT_TIMEOUT=15', '-e', 'PGPASSWORD', 'supabase_db_laoji', 'psql', info, ...PSQL];
}
export async function runHealth(env, io) {
  const state = { mode: 'live' };
  const stop = (code) => render(state, code);
  const reason = refuseReason(env);
  if (reason) { state.env = `fail ${reason}`; return stop(1); }
  const url = stagingUrl(env.SUPABASE_URL ?? '');
  if (!url.ok || !headerSafe(env.SUPABASE_ANON_KEY) || !headerSafe(env.SUPABASE_DB_PASSWORD)) {
    state.env = 'fail missing-secret';
    return stop(1);
  }
  const pool = POOL.exec(env.SUPABASE_DB_HOST ?? '');
  Object.assign(state, { env: 'pass', url: 'pass', 'url-shape': 'supabase-co', 'db-shape': pool ? 'pooler' : 'direct' });
  if (pool) state.region = pool[1];
  let status = 0;
  try { status = await io.fetch(`${url.origin}/auth/v1/health`, { apikey: env.SUPABASE_ANON_KEY }); } catch { status = 0; }
  if (status !== 200) { state['auth-health'] = 'fail'; return stop(1); }
  state['auth-health'] = 'pass';
  const args = dockerArgs(env);
  const child = { PGPASSWORD: env.SUPABASE_DB_PASSWORD };
  for (const name of ['PATH', 'SystemRoot', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'COMSPEC']) if (process.env[name]) child[name] = process.env[name];
  const queried = args ? io.spawn(args, readOnlySql(KEY_TABLES), child) : null;
  if (!queried || queried.status !== 0) { state.db = 'fail query'; return stop(1); }
  const parsed = parseProbe(queried.stdout ?? '');
  if (!parsed.ok) { state.db = 'fail query'; return stop(1); }
  state.db = 'pass';
  const compared = compareHeads(APPROVED, parsed.versions);
  const nums = parsed.versions.map((item) => (/^([0-9]{4})/.exec(item) ?? [])[1]).filter(Boolean);
  state.migrations = compared.ok ? `pass ${nums.join(',')}` : compared.reason;
  state.tables = tableLine(parsed.tables);
  const knownApp = new Set(['production', 'dev', 'missing']);
  const app = parsed.got.app_env;
  state['app-env'] = app === 'staging' ? 'pass' : knownApp.has(app ?? '') ? `fail ${app}` : 'fail';
  const avatars = parsed.got.avatars;
  state.avatars = avatars === 'private' ? 'pass' : avatars === 'public' || avatars === 'missing' ? `fail ${avatars}` : 'fail';
  state['pg-cron'] = cronLine(parsed.got);
  const ok = compared.ok && state.tables.startsWith('pass') && state['app-env'] === 'pass' && state.avatars === 'pass' && state['pg-cron'] === 'pass';
  return stop(ok ? 0 : 1);
}
function dockerArgsAllowed(args) {
  const info = args?.[8];
  return args?.length === 16
    && args.slice(0, 8).join(' ') === 'exec -i -e PGCONNECT_TIMEOUT=15 -e PGPASSWORD supabase_db_laoji psql'
    && typeof info === 'string'
    && /^host=[a-z0-9.-]+ port=\d{2,5} user=[a-z0-9.]+ dbname=[a-z0-9_]+ sslmode=require$/.test(info)
    && !/password=/i.test(info)
    && args.slice(9).join(' ') === PSQL.join(' ');
}
function realIo() {
  return {
    async fetch(url, headers) {
      if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co\/auth\/v1\/health$/.test(url)) throw new Error('fetch');
      if (!headers || Object.keys(headers).join(',') !== 'apikey' || !headerSafe(headers.apikey)) throw new Error('fetch');
      return (await fetch(url, { redirect: 'error', headers, signal: AbortSignal.timeout(20000) })).status;
    },
    spawn(args, input, childEnv) {
      if (!dockerArgsAllowed(args) || !childEnv || !headerSafe(childEnv.PGPASSWORD)) return { status: 1, stdout: '' };
      try { assertReadOnly(input); } catch { return { status: 1, stdout: '' }; }
      const result = spawnSync('docker', args, {
        input, env: childEnv, encoding: 'utf8', windowsHide: true, shell: false, timeout: 30000, maxBuffer: 1024 * 1024,
      });
      return { status: result.status, stdout: result.stdout ?? '' };
    },
  };
}
function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}
async function main(argv, env, io) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { process.stdout.write('usage: node scripts/staging/health-readonly.mjs\n'); return 0; }
  if (args.length > 0) { process.stdout.write('health-readonly: fail\n'); return 2; }
  const result = await runHealth(env, io);
  process.stdout.write(result.text);
  return result.code;
}
if (ranAsCli()) {
  main(process.argv, process.env, realIo()).then((code) => process.exit(code)).catch(() => {
    process.stdout.write('health-readonly: fail\n');
    process.exit(1);
  });
}
