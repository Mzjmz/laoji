/**
 * 隔离门禁库。本机 56100–56999，或 ISOLATED_DB=1 且库名 gate_/gate- 的 54329。
 * 55321–55324 与试用容器在加载期拒绝，不回退到 supabase status。
 */
import { readFileSync } from 'node:fs';

const TRIAL_PORTS = new Set([55321, 55322, 55323, 55324]);
const TRIAL_CONTAINERS = new Set([
  'supabase_db_laoji',
  'supabase_kong_laoji',
  'supabase_auth_laoji',
]);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
const API_KEYS = ['GATE_API_URL', 'SUPABASE_URL', 'API_URL'] as const;
const ANON_KEYS = ['SUPABASE_ANON_KEY', 'ANON_KEY'] as const;
const SERVICE_KEYS = ['SUPABASE_SERVICE_ROLE_KEY', 'SERVICE_ROLE_KEY'] as const;

export type Endpoint = { origin: string; port: number; host: string; dbName: string };
export type GateEnv = {
  apiUrl: string;
  apiPort: number;
  anon: string;
  service: string;
  mailUrl: string;
  mailPort: number;
  dbUrl: string;
  dbPort: number;
  dbContainer: string;
};
type Env = Record<string, string | undefined>;
type Flags = { isolated?: boolean; dbName?: string; schemes?: readonly string[] };

function pick(bag: Env, keys: readonly string[]): string {
  for (const key of keys) {
    const value = bag[key]?.trim();
    if (value) return value;
  }
  return '';
}

function schemeOf(raw: string): string {
  return /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase() ?? '';
}

export function assertGateContainer(name: string): string {
  const trimmed = name.trim();
  if (
    !trimmed ||
    TRIAL_CONTAINERS.has(trimmed) ||
    !/^supabase_db_gate-[a-z0-9](?:[a-z0-9-]{0,30})?$/.test(trimmed)
  ) {
    throw new Error('refuse container');
  }
  return trimmed;
}

export function assertIsolatedEndpoint(raw: string, flags: Flags = {}): Endpoint {
  const scheme = schemeOf(raw);
  let url: URL;
  try {
    url = new URL(raw.replace(/^[a-z][a-z0-9+.-]*:/i, 'http:'));
  } catch {
    throw new Error('refuse url');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!LOCAL_HOSTS.has(host)) throw new Error('refuse host');
  const port = Number(url.port);
  if (!Number.isInteger(port) || port <= 0 || TRIAL_PORTS.has(port)) throw new Error('refuse port');
  const allowed = flags.schemes ?? ['http', 'postgres', 'postgresql'];
  if (!allowed.includes(scheme)) throw new Error('refuse url');
  const dbName = flags.dbName ?? url.pathname.replace(/^\//, '').split('/')[0] ?? '';
  const gatePort = port >= 56100 && port <= 56999;
  const isolatedSlot =
    port === 54329 && flags.isolated === true && /^gate[_-][a-z0-9]/.test(dbName);
  if (!gatePort && !isolatedSlot) throw new Error('refuse port');
  return { origin: url.origin, port, host, dbName };
}

function choose(env: Env, file: Env, keys: readonly string[], flags: Flags): Endpoint | undefined {
  const fromEnv = pick(env, keys);
  const fromFile = pick(file, keys);
  if (fromEnv) assertIsolatedEndpoint(fromEnv, flags);
  if (fromFile) assertIsolatedEndpoint(fromFile, flags);
  const raw = fromEnv || fromFile;
  return raw ? assertIsolatedEndpoint(raw, flags) : undefined;
}

function assertPortToken(raw: string, flags: Flags): void {
  if (!raw) return;
  if (!/^\d+$/.test(raw)) throw new Error('refuse port');
  assertIsolatedEndpoint(`http://127.0.0.1:${raw}/`, flags);
}

function assertContainerPair(env: Env, file: Env): string {
  const fromEnv = pick(env, ['GATE_DB_CONTAINER']);
  const fromFile = pick(file, ['GATE_DB_CONTAINER']);
  if (fromEnv) assertGateContainer(fromEnv);
  if (fromFile) assertGateContainer(fromFile);
  return fromEnv || fromFile;
}

export function parseGateFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^(?:export\s+)?([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
    if (!match?.[1]) continue;
    let value = match[2] ?? '';
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"));
    if (quoted) value = value.slice(1, -1);
    out[match[1]] = value;
  }
  return out;
}

export function resolveIsolatedGate(env: Env, fileText?: string): GateEnv {
  const file = fileText ? parseGateFile(fileText) : {};
  const isolated = (pick(env, ['ISOLATED_DB']) || pick(file, ['ISOLATED_DB'])) === '1';
  const dbFlags: Flags = { isolated };
  const db = choose(env, file, ['DB_URL'], dbFlags);
  const dbName = db?.dbName ?? '';
  const httpFlags: Flags = { isolated, schemes: ['http'], ...(dbName ? { dbName } : {}) };
  assertPortToken(pick(env, ['DB_PORT']), httpFlags);
  assertPortToken(pick(file, ['DB_PORT']), httpFlags);
  const api = choose(env, file, API_KEYS, httpFlags);
  if (!api) throw new Error('isolated gate env missing');
  const anon = pick(env, ANON_KEYS) || pick(file, ANON_KEYS);
  const service = pick(env, SERVICE_KEYS) || pick(file, SERVICE_KEYS);
  if (!anon || !service) throw new Error('isolated gate key missing');
  const mail = choose(env, file, ['MAILPIT_URL'], httpFlags);
  if (!mail) throw new Error('refuse mail');
  return {
    apiUrl: api.origin,
    apiPort: api.port,
    anon,
    service,
    mailUrl: mail.origin,
    mailPort: mail.port,
    dbUrl: db ? pick(env, ['DB_URL']) || pick(file, ['DB_URL']) : '',
    dbPort: db?.port ?? 0,
    dbContainer: assertContainerPair(env, file),
  };
}

function refuseLocalEnvFile(filePath: string): void {
  const base = (filePath.replaceAll('\\', '/').split('/').pop() ?? '').toLowerCase();
  if (/^\.env.*\.local$/.test(base)) throw new Error('refuse env file');
}

export function assertApiUrl(raw: string, env: Env = process.env): string {
  const gate = loadIsolatedGate(env);
  let origin = '';
  try {
    origin = new URL(raw).origin;
  } catch {
    throw new Error('refuse url');
  }
  if (origin !== gate.apiUrl) throw new Error('refuse port');
  return origin;
}

export function loadIsolatedGate(env: Env = process.env): GateEnv {
  const filePath = env.GATE_ENV_FILE?.trim() ?? '';
  if (!filePath) return resolveIsolatedGate(env);
  refuseLocalEnvFile(filePath);
  return resolveIsolatedGate(env, readFileSync(filePath, 'utf8'));
}

export function applyIsolatedGate(env: Env = process.env): GateEnv {
  const gate = loadIsolatedGate(env);
  env.SUPABASE_URL = gate.apiUrl;
  env.SUPABASE_ANON_KEY = gate.anon;
  env.SUPABASE_SERVICE_ROLE_KEY = gate.service;
  env.MAILPIT_URL = gate.mailUrl;
  if (gate.dbUrl) env.DB_URL = gate.dbUrl;
  if (gate.dbContainer) env.GATE_DB_CONTAINER = gate.dbContainer;
  return gate;
}
