#!/usr/bin/env node
/**
 * Local Docker read-only health check. Node built-ins only.
 * Refuses a non-local SUPABASE_URL or SUPABASE_DB_URL.
 * Live mode probes /auth/v1/health, then selects the migration head and key
 * tables in one read-only transaction and rolls it back. --dry does not connect.
 * Usage: node scripts/ops/health-check.mjs [--dry]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '../..');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LOCAL_BIND = new Set(['127.0.0.1', '0.0.0.0', '::', '::1', '']);

/** Connection health only. Not quota, failed-task, or pending-delete counts. */
export const KEY_TABLES = Object.freeze([
  'profile', 'space', 'entry', 'conversation', 'message',
  'job_card', 'ppt_project', 'public_config', 'system_config',
]);

const SQL_LINE = [
  /^begin;$/,
  /^set local transaction_read_only = on;$/,
  /^select 'version:' \|\| version from supabase_migrations\.schema_migrations order by version;$/,
  /^select 'table:[a-z_]+' from \(\(select 1 from public\.[a-z_]+ limit 0\) union all select 1\) as probe limit 1;$/,
  /^rollback;$/,
];

const WRITE_WORD =
  /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/;
const PSQL_TAIL = [
  'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
  '-X', '-q', '-A', '-t', '--no-password',
];

export function checkHttpUrl(raw, apiPort) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'parse' };
  }
  if (url.username || url.password) return { ok: false, reason: 'userinfo' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (!LOCAL_HOSTS.has(url.hostname)) return { ok: false, reason: 'non-local' };
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return { ok: false, reason: 'path' };
  }
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (String(port) !== String(apiPort)) return { ok: false, reason: 'port' };
  return { ok: true, origin: url.origin };
}

export function checkDbUrl(raw, dbPort) {
  const match =
    /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?(?:\/[^?#]*)?(?:\?[^#]*)?$/i.exec(
      raw.trim(),
    );
  if (!match) return { ok: false, reason: 'parse' };
  const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
  if (!LOCAL_HOSTS.has(host)) return { ok: false, reason: 'non-local' };
  if ((match[2] || '5432') !== String(dbPort)) return { ok: false, reason: 'port' };
  return { ok: true };
}

export function dockerHostOk(value) {
  if (!value) return true;
  return /^(unix:|npipe:)/i.test(value);
}

/** @returns {string | null} */
function sectionPort(text, name) {
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]\s*$/.exec(line.trim());
    if (header) {
      if (inSection) return null;
      inSection = header[1] === name;
      continue;
    }
    if (!inSection) continue;
    const port = /^port\s*=\s*(\d+)\s*$/.exec(line.trim());
    if (port) return port[1];
  }
  return null;
}

export function parseConfig(text) {
  const project = /^project_id\s*=\s*"([a-z0-9_-]+)"\s*$/m.exec(text);
  if (!project) return null;
  const apiPort = sectionPort(text, 'api');
  const dbPort = sectionPort(text, 'db');
  if (!apiPort || !dbPort) return null;
  return { projectId: project[1], apiPort, dbPort };
}

export function fileVersions(names) {
  const versions = [];
  for (const name of names) {
    if (!name.endsWith('.sql')) continue;
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
    if (!match) return { ok: false };
    versions.push(match[1]);
  }
  versions.sort();
  const unique = [...new Set(versions)];
  if (unique.length === 0 || unique.length !== versions.length) return { ok: false };
  return { ok: true, versions: unique, head: unique[unique.length - 1] };
}

export function compareHeads(expected, appliedRaw) {
  const applied = [];
  for (const raw of appliedRaw) {
    const match = /^([0-9]{4})(?:_[a-z0-9_]+)?$/.exec(raw);
    if (!match) return { ok: false, reason: 'fail version' };
    applied.push(match[1]);
  }
  const got = [...new Set(applied)].sort();
  const missing = expected.filter((version) => !got.includes(version));
  const extra = got.filter((version) => !expected.includes(version));
  if (missing.length === 0 && extra.length === 0) return { ok: true };
  const parts = ['fail mismatch'];
  if (missing.length > 0) parts.push(`missing ${missing.join(',')}`);
  if (extra.length > 0) parts.push(`extra ${extra.join(',')}`);
  return { ok: false, reason: parts.join(' ') };
}

export function assertSqlLines(sql) {
  const lines = sql.split('\n').filter((line) => line.length > 0);
  if (lines.at(0) !== 'begin;' || lines.at(-1) !== 'rollback;') throw new Error('sql');
  if (lines[1] !== 'set local transaction_read_only = on;') throw new Error('sql');
  for (const line of lines) {
    if (!SQL_LINE.some((rule) => rule.test(line))) throw new Error('sql');
  }
  if (WRITE_WORD.test(sql.toLowerCase())) throw new Error('sql');
}

export function readOnlySql(tables) {
  const lines = [
    'begin;',
    'set local transaction_read_only = on;',
    "select 'version:' || version from supabase_migrations.schema_migrations order by version;",
  ];
  for (const table of tables) {
    if (!/^[a-z_]+$/.test(table)) throw new Error('sql');
    lines.push(
      `select 'table:${table}' from ((select 1 from public.${table} limit 0) union all select 1) as probe limit 1;`,
    );
  }
  lines.push('rollback;');
  const sql = `${lines.join('\n')}\n`;
  assertSqlLines(sql);
  return sql;
}

export function parseQuery(stdout) {
  const versions = [];
  const tables = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const version = /^version:([0-9]{4}(?:_[a-z0-9_]+)?)$/.exec(trimmed);
    if (version) {
      versions.push(version[1]);
      continue;
    }
    const table = /^table:([a-z_]+)$/.exec(trimmed);
    if (table) {
      tables.push(table[1]);
      continue;
    }
    return { ok: false };
  }
  return { ok: true, versions, tables };
}

export function portsLookLocal(stdout, dbPort) {
  let parsed;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return false;
  }
  const binds = parsed?.['5432/tcp'];
  if (!Array.isArray(binds) || binds.length === 0) return false;
  return binds.every(
    (bind) => bind && LOCAL_BIND.has(bind.HostIp) && String(bind.HostPort) === String(dbPort),
  );
}

function tableLine(found) {
  if (found.some((name) => !KEY_TABLES.includes(name))) return 'fail extra';
  const missing = KEY_TABLES.filter((name) => !found.includes(name));
  if (missing.length > 0) return `fail ${missing[0]}`;
  return 'pass';
}

function render(state, code) {
  const lines = [`mode: ${state.mode}`, `url: ${state.url}`];
  if (state.dbUrl) lines.push(`db-url: ${state.dbUrl}`);
  if (state.db) lines.push(`db: ${state.db}`);
  if (state.head) lines.push(`migration-head: ${state.head}`);
  if (state.tables) lines.push(`tables: ${state.tables}`);
  lines.push(`health-check: ${code === 0 ? 'pass' : 'fail'}`);
  return { code, text: `${lines.join('\n')}\n` };
}

export async function runCheck(env, io, options = {}) {
  const state = { mode: options.dry ? 'dry' : 'live' };
  const stop = (code) => render(state, code);
  const urlRaw = (env.SUPABASE_URL ?? '').trim();
  if (!urlRaw) {
    state.url = 'fail missing';
    return stop(1);
  }

  let configText;
  try {
    configText = io.readText(io.configPath);
  } catch {
    state.url = 'fail config';
    return stop(1);
  }
  const config = parseConfig(configText);
  if (!config) {
    state.url = 'fail config';
    return stop(1);
  }

  const http = checkHttpUrl(urlRaw, config.apiPort);
  if (!http.ok) {
    state.url = `fail ${http.reason}`;
    return stop(1);
  }
  state.url = 'pass';

  const dbRaw = (env.SUPABASE_DB_URL ?? '').trim();
  if (dbRaw) {
    const dbUrl = checkDbUrl(dbRaw, config.dbPort);
    if (!dbUrl.ok) {
      state.dbUrl = `fail ${dbUrl.reason}`;
      return stop(1);
    }
    state.dbUrl = 'pass';
  }

  let names;
  try {
    names = io.listMigrations();
  } catch {
    state.head = 'fail files';
    return stop(1);
  }
  const files = fileVersions(names);
  if (!files.ok) {
    state.head = 'fail files';
    return stop(1);
  }

  if (options.dry) {
    state.head = `pass ${files.head}`;
    state.tables = 'skip';
    return stop(0);
  }

  if (!dockerHostOk(env.DOCKER_HOST)) {
    state.db = 'fail docker-host';
    return stop(1);
  }

  let status = 0;
  try {
    status = await io.fetch(`${http.origin}/auth/v1/health`);
  } catch {
    status = 0;
  }
  if (status !== 200) {
    state.url = 'fail unreachable';
    return stop(1);
  }

  const container = `supabase_db_${config.projectId}`;
  const inspected = io.spawn(
    ['inspect', '--format', '{{json .NetworkSettings.Ports}}', container],
    null,
  );
  if (!inspected || inspected.status !== 0 || !portsLookLocal(inspected.stdout, config.dbPort)) {
    state.db = 'fail container';
    return stop(1);
  }

  const sql = readOnlySql(KEY_TABLES);
  const queried = io.spawn(['exec', '-i', container, ...PSQL_TAIL], sql);
  if (!queried || queried.status !== 0) {
    state.db = 'fail query';
    return stop(1);
  }
  const parsed = parseQuery(queried.stdout);
  if (!parsed.ok) {
    state.db = 'fail query';
    return stop(1);
  }
  const compared = compareHeads(files.versions, parsed.versions);
  state.tables = tableLine(parsed.tables);
  if (!compared.ok) {
    state.head = compared.reason;
    return stop(1);
  }
  state.head = `pass ${files.head}`;
  return stop(state.tables === 'pass' ? 0 : 1);
}

function dockerArgsAllowed(args) {
  if (
    args[0] === 'inspect' &&
    args.length === 4 &&
    args[1] === '--format' &&
    args[2] === '{{json .NetworkSettings.Ports}}' &&
    /^supabase_db_[a-z0-9_-]+$/.test(args[3])
  ) {
    return true;
  }
  return (
    args[0] === 'exec' &&
    args[1] === '-i' &&
    /^supabase_db_[a-z0-9_-]+$/.test(args[2] ?? '') &&
    args.slice(3).join(' ') === PSQL_TAIL.join(' ')
  );
}

function realIo() {
  const configPath = path.join(REPO, 'supabase/config.toml');
  const migrations = path.join(REPO, 'supabase/migrations');
  return {
    configPath,
    readText(file) {
      if (file !== configPath) throw new Error('config');
      return fs.readFileSync(file, 'utf8');
    },
    listMigrations() {
      return fs.readdirSync(migrations);
    },
    async fetch(url) {
      if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/auth\/v1\/health$/.test(url)) {
        throw new Error('fetch');
      }
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      });
      return response.status;
    },
    spawn(args, input) {
      if (!dockerArgsAllowed(args)) return { status: 1, stdout: '' };
      const result = spawnSync('docker', args, {
        input: input ?? undefined,
        encoding: 'utf8',
        windowsHide: true,
        shell: false,
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      });
      return { status: result.status, stdout: result.stdout ?? '' };
    },
  };
}

function ranAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

async function main(argv, env, io) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write('usage: node scripts/ops/health-check.mjs [--dry]\n');
    return 0;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry')) {
    process.stdout.write('health-check: fail\n');
    return 2;
  }
  const result = await runCheck(env, io, { dry: args[0] === '--dry' });
  process.stdout.write(result.text);
  return result.code;
}

if (ranAsCli()) {
  main(process.argv, process.env, realIo())
    .then((code) => process.exit(code))
    .catch(() => {
      process.stdout.write('health-check: fail\n');
      process.exit(1);
    });
}
