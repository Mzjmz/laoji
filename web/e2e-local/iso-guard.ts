/**
 * 隔离验收启动守卫。纯函数：不读文件、不连网、不启动 Playwright。
 * 门禁只接受 loopback 上的 56100–56999。应用/夹具只接受 3693、3694、3695。
 * 54329 在 ISOLATED_DB=1 时仍然拒绝。
 */
const TRIAL_PORT_BASE = 55_320;
const TRIAL_PORTS = [1, 2, 3, 4].map((offset) => TRIAL_PORT_BASE + offset);
const BANNED_PORTS = new Set<number>([3001, ...TRIAL_PORTS]);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const TRIAL_CONTAINERS = ['supabase_db_laoji', 'supabase_kong_laoji', 'supabase_auth_laoji'] as const;
const GATE_URL_KEYS = ['GATE_API_URL', 'SUPABASE_URL', 'API_URL', 'MAILPIT_URL', 'DB_URL', 'INBUCKET_URL'] as const;
const APP_URL_KEYS = ['T81_FIXTURE_ORIGIN', 'ISO_APP_ORIGIN', 'ISO_FIXTURE_ORIGIN'] as const;
const GATE_SCHEMES = new Set(['http', 'postgres', 'postgresql']);

export const ISO_RUNBOOK_PORT = 3693;
export const ISO_FIXTURE_PORT = 3694;
export const ISO_PROFILE_PORT = 3695;
const APP_PORTS = new Set<number>([ISO_RUNBOOK_PORT, ISO_FIXTURE_PORT, ISO_PROFILE_PORT]);

export type IsoKind = 'gate' | 'app';
export type IsoFlags = { isolatedDb?: boolean };
export type IsoEndpoint = { host: string; port: number };
type EnvBag = Readonly<Record<string, string | undefined>>;

function schemeOf(raw: string): string {
  return /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase() ?? '';
}

export function assertIsoHost(host: string): string {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!LOOPBACK.has(normalized)) throw new Error('refuse host');
  return normalized;
}

/** 54329 不是合法门禁端口，调用方传入 isolatedDb 也不放行。 */
export function assertIsoPort(port: number, kind: IsoKind, flags: IsoFlags = {}): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('refuse port');
  const isolatedDbPort = flags.isolatedDb === true && port === 54329;
  if (isolatedDbPort || port === 54329 || BANNED_PORTS.has(port)) throw new Error('refuse port');
  if (kind === 'gate') {
    if (port < 56_100 || port > 56_999) throw new Error('refuse port');
    return;
  }
  if (!APP_PORTS.has(port)) throw new Error('refuse port');
}

export function assertIsoUrl(raw: string, kind: IsoKind, flags: IsoFlags = {}): IsoEndpoint {
  const scheme = schemeOf(raw);
  const allowed = kind === 'gate' ? GATE_SCHEMES : new Set(['http']);
  if (!allowed.has(scheme)) throw new Error('refuse url');
  let url: URL;
  try {
    url = new URL(raw.replace(/^[a-z][a-z0-9+.-]*:/i, 'http:'));
  } catch {
    throw new Error('refuse url');
  }
  const host = assertIsoHost(url.hostname);
  if (!url.port) throw new Error('refuse port');
  const port = Number(url.port);
  assertIsoPort(port, kind, flags);
  return { host, port };
}

export function assertNoTrialDocker(command: string): void {
  const text = command.trim();
  if (!text) return;
  for (const name of TRIAL_CONTAINERS) {
    if (text === name || text.includes(name)) throw new Error('refuse trial container');
  }
}

/** 只接受隔离栈 `.env.gate`。路径里出现 `.env.local` 也拒绝。 */
export function assertGateEnvFile(filePath: string): string {
  const trimmed = filePath.trim();
  const normalized = trimmed.replaceAll('\\', '/').toLowerCase();
  const base = normalized.split('/').pop() ?? '';
  if (!trimmed || base !== '.env.gate' || normalized.includes('.env.local')) throw new Error('refuse env file');
  return trimmed;
}

export function assertIsoEnvBag(bag: EnvBag, flags: IsoFlags = {}, requireGate = false): void {
  const next = { isolatedDb: flags.isolatedDb === true || bag.ISOLATED_DB === '1' };
  let sawGateUrl = false;
  for (const key of GATE_URL_KEYS) {
    const value = bag[key]?.trim();
    if (!value) continue;
    assertIsoUrl(value, 'gate', next);
    sawGateUrl = true;
  }
  for (const key of APP_URL_KEYS) {
    const value = bag[key]?.trim();
    if (!value) continue;
    assertIsoUrl(value, 'app', next);
  }
  const dbPort = bag.DB_PORT?.trim() ?? '';
  if (dbPort) {
    if (!/^\d+$/.test(dbPort)) throw new Error('refuse port');
    assertIsoPort(Number(dbPort), 'gate', next);
  }
  const container = bag.GATE_DB_CONTAINER?.trim() ?? '';
  if (container) assertNoTrialDocker(container);
  const gateFile = bag.GATE_ENV_FILE?.trim() ?? '';
  if (gateFile) assertGateEnvFile(gateFile);
  if (requireGate && !sawGateUrl) throw new Error('refuse port');
}
