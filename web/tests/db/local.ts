import { spawnSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const TRIAL = new Set([55321, 55322, 55323, 55324]);
function parsedPort(raw: string): number {
  let url: URL;
  try {
    url = new URL(raw.replace(/^[a-z][a-z0-9+.-]*:/i, 'http:'));
  } catch {
    throw new Error('refuse url');
  }
  if (!LOCAL_HOSTS.has(url.hostname)) throw new Error('refuse host');
  const port = Number(url.port);
  if (!Number.isInteger(port) || port <= 0 || TRIAL.has(port)) throw new Error('refuse port');
  return port;
}
function gatePort(port: number): boolean {
  return port >= 56100 && port <= 56999;
}
export function assertApi(url: string): void {
  if (!gatePort(parsedPort(url))) throw new Error('refuse port');
}
export function mailpitUrl(apiUrl: string): string {
  assertApi(apiUrl);
  const raw = process.env.MAILPIT_URL?.trim() ?? '';
  if (!raw || !gatePort(parsedPort(raw))) throw new Error('refuse mail');
  return raw.replace(/\/$/, '');
}
export function sqlDatabase(): string {
  const raw = process.env.DB_URL?.trim() ?? '';
  if (!raw) return 'postgres';
  const name = raw.match(/\/([A-Za-z_][A-Za-z0-9_-]{0,62})(?:\?|$)/)?.[1];
  if (!name) throw new Error('refuse db');
  return name;
}
function dockerText(args: string[]): string {
  const run = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
  if ((run.status ?? 1) !== 0) throw new Error('refuse db');
  return run.stdout ?? '';
}
function containerByHostPort(port: string): string {
  const ids = dockerText(['ps', '-q'])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const hits: string[] = [];
  for (const id of ids) {
    let ports = '';
    try {
      ports = dockerText(['inspect', '-f', '{{json .NetworkSettings.Ports}}', id]);
    } catch {
      continue;
    }
    if (ports.includes(`"HostPort":"${port}"`)) hits.push(id);
  }
  if (hits.length !== 1 || !hits[0]) throw new Error('refuse db');
  return hits[0];
}
export function dbContainer(apiUrl: string): string {
  assertApi(apiUrl);
  const named = process.env.GATE_DB_CONTAINER?.trim() ?? '';
  if (named) {
    if (!/^supabase_db_gate-[a-z0-9](?:[a-z0-9-]{0,30})?$/.test(named))
      throw new Error('refuse container');
    return named;
  }
  const dbUrl = process.env.DB_URL?.trim() ?? '';
  if (!dbUrl) throw new Error('refuse db');
  const port = parsedPort(dbUrl);
  const slot = process.env.ISOLATED_DB === '1' && /^gate[_-][a-z0-9]/.test(sqlDatabase());
  if (port === 54329 ? !slot : !gatePort(port)) throw new Error('refuse db');
  return containerByHostPort(String(port));
}

export type LocalDb = { url: string; anon: string; service: string };
export type Gate = { db: LocalDb; skip?: undefined } | { db?: undefined; skip: string };

/** 只认本机门禁 URL。试用端口和外网地址直接拒绝，不发起连接。缺 SUPABASE_URL/.env.gate 时硬失败，禁止空跑通过。 */
export function gate(): Gate {
  const url = process.env.SUPABASE_URL?.trim() ?? '';
  const anon = process.env.SUPABASE_ANON_KEY?.trim() ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  if (!url || !anon || !service) {
    if (url) assertApi(url);
    throw new Error('refuse env: missing SUPABASE_URL or keys (load .env.gate)');
  }
  assertApi(url);
  return { db: { url, anon, service } };
}

export function serviceClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** 登录后的这个客户端自己带会话。另建客户端会退回 anon，auth.uid() 为空。 */
export async function signIn(db: LocalDb, admin: SupabaseClient, label: string, id?: string) {
  const email = `${label}.${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  if (id) await admin.auth.admin.deleteUser(id);
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    ...(id ? { id } : {}),
  });
  if (created.error || !created.data.user) {
    throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
  }
  const client = createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session)
    throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
  return { id: created.data.user.id, client };
}

type User = Awaited<ReturnType<typeof signIn>>;

export async function withUsers<T>(
  db: LocalDb,
  fn: (ctx: { admin: SupabaseClient; a: User; b: User }) => Promise<T>,
  ids?: { a?: string; b?: string },
): Promise<T> {
  const admin = serviceClient(db);
  const a = await signIn(db, admin, 'a', ids?.a);
  try {
    const b = await signIn(db, admin, 'b', ids?.b);
    try {
      return await fn({ admin, a, b });
    } finally {
      await admin.auth.admin.deleteUser(b.id);
    }
  } finally {
    await admin.auth.admin.deleteUser(a.id);
  }
}
