/** 巡检目标。54329 仅在 ISOLATED_DB=1 且库名 gate_/gate- 时允许，且不是 55321–55324。不调用 docker。 */
export const TRIAL_PORTS = [55321, 55322, 55323, 55324] as const;
export const SQL_SLOT_PORT = 54329;
export type InspectSlot = { isolated: boolean; dbName: string };
export type PortIo = { listIds(): string[]; portsOf(id: string): string };
type Env = Record<string, string | undefined>;
const CONTAINER = /^supabase_db_gate-[a-z0-9](?:[a-z0-9-]{0,30})?$/;
const DB_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
const CID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export function isTrialPort(port: number): boolean {
  return (TRIAL_PORTS as readonly number[]).includes(port);
}
/** 54329 走隔离槽位；其余只接受 56100–56999。通过之后才允许连接。 */
export function assertInspectPort(port: number, slot: InspectSlot): void {
  if (isTrialPort(SQL_SLOT_PORT) || !Number.isInteger(port) || port <= 0 || isTrialPort(port)) {
    throw new Error('refuse port');
  }
  if (port === SQL_SLOT_PORT) {
    if (!slot.isolated || !/^gate[_-][a-z0-9]/.test(slot.dbName)) throw new Error('refuse db');
    return;
  }
  if (port < 56100 || port > 56999) throw new Error('refuse port');
}
function publishesTrial(ports: string): boolean {
  return TRIAL_PORTS.some((trial) => ports.includes(`"HostPort":"${trial}"`));
}
export function pickInspectContainer(io: PortIo, port: number, slot: InspectSlot): string {
  assertInspectPort(port, slot);
  const hits = io.listIds().filter((id) => {
    const ports = io.portsOf(id);
    return (
      !publishesTrial(ports) &&
      ports.includes('"HostIp":"127.0.0.1"') &&
      ports.includes(`"HostPort":"${port}"`)
    );
  });
  const cid = hits.length === 1 ? hits[0] : '';
  if (!cid || !CID.test(cid)) throw new Error('refuse db');
  return cid;
}
function readEndpoint(raw: string): { port: number; dbName: string } {
  let url: URL;
  try {
    url = new URL(raw.replace(/^[a-z][a-z0-9+.-]*:/i, 'http:'));
  } catch {
    throw new Error('refuse url');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') throw new Error('refuse host');
  return { port: Number(url.port), dbName: url.pathname.replace(/^\//, '').split('/')[0] ?? '' };
}
export function resolveInspectTarget(io: PortIo, env: Env): { cid: string; database: string } {
  const raw = env.DB_URL?.trim() ?? '';
  if (!raw) throw new Error('refuse db');
  const { port, dbName } = readEndpoint(raw);
  const slot = { isolated: env.ISOLATED_DB === '1', dbName };
  assertInspectPort(port, slot);
  const container = env.GATE_DB_CONTAINER?.trim() ?? '';
  if (container && !CONTAINER.test(container)) throw new Error('refuse container');
  const named = DB_NAME.test(dbName);
  if (port === SQL_SLOT_PORT && !named) throw new Error('refuse db');
  const database = named ? dbName : 'postgres';
  if (container) return { cid: container, database };
  return { cid: pickInspectContainer(io, port, slot), database };
}
