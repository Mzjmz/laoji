#!/usr/bin/env node
/** 试用 bridge 队列只读监视。只 docker exec supabase_db_laoji。--once：0 无告警，2 有告警，1 库不可达或配置错。 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTAINER = 'supabase_db_laoji';
const DEFAULT_WT = 'D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial';
const DEBOUNCE_MS = 5 * 60 * 1000, SPIN_MS = 3 * 60 * 1000, DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WRITE_WORD = /\b(insert|update|delete|drop|alter|truncate|create|grant)\b/i;
const PSQL = ['psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t', '--no-password'];
const INSPECT = ['inspect', '--format', '{{json .NetworkSettings.Ports}}', CONTAINER];
// 无 updated_at：cancelled/failed 用 created_at > now()-10min 近似。租约不写死，过期只看 claim_expires_at。
export const WATCH_SQL = [
  'set default_transaction_read_only = on;',
  'begin read only;',
  'set local transaction_read_only = on;',
  "select 'q|' || count(*)::bigint || '|' || coalesce(extract(epoch from (now() - min(created_at)))::bigint::text, '') || '|' || case when min(created_at) < now() - interval '3 minutes' then 'yes' else 'no' end from public.bridge_job where status = 'queued';",
  "select 'd|' || id::text || '|' || kind || '|' || status || '|' || attempts::text from public.bridge_job where status = 'queued' order by created_at asc limit 1;",
  "select 'e|' || count(*)::bigint from public.bridge_job where status = 'running' and (claim_expires_at is null or claim_expires_at <= now());",
  "select 't|' || id::text || '|' || kind || '|' || status || '|' || attempts::text from public.bridge_job where status in ('cancelled', 'failed') and created_at > now() - interval '10 minutes' order by created_at asc;",
  'rollback;',
].join('\n') + '\n';

export function readWorkerLeaseSeconds(source) {
  const match = /\blease_seconds\b["']?\s*[:=]\s*(\d+)/.exec(source ?? '');
  return match ? Number(match[1]) : null;
}
export function assertWatchSql(sql) {
  if (typeof sql !== 'string' || WRITE_WORD.test(sql)) throw new Error('sql');
  if (/\bpayload_redacted\b/i.test(sql) || /\bresult\b/i.test(sql)) throw new Error('sql');
  if (sql !== WATCH_SQL) throw new Error('sql');
}
export function backoffMs(down, interval) {
  return down ? Math.min(interval * 4, DEBOUNCE_MS) : interval;
}
function checkDbTarget(raw) {
  const text = (raw ?? '').trim();
  if (!text) return { ok: true };
  const match = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?(?:\/[^?#]*)?(?:\?[^#]*)?$/i.exec(text);
  if (!match) return { ok: false, reason: 'parse' };
  const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
  if (host !== '127.0.0.1' && host !== 'localhost') return { ok: false, reason: 'non-local' };
  if (match[2] !== '55322') return { ok: false, reason: 'port' };
  return { ok: true };
}
function blank() {
  return { dbAlerted: false, queued: { on: false, last: 0 }, lease: { on: false, last: 0 }, spin: { job: '', since: 0, on: false, last: 0 }, seen: {} };
}
function loadState(text) {
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || !raw.queued || !raw.lease || !raw.spin || !raw.seen) return blank();
    return raw;
  } catch { return blank(); }
}
function rowOf(parts) {
  const id = String(parts[1] ?? '').toLowerCase();
  if (!UUID.test(id) || !/^[a-z0-9_]{1,32}$/.test(parts[2]) || !/^(queued|running|succeeded|failed|cancelled)$/.test(parts[3]) || !/^\d+$/.test(parts[4] ?? '')) return null;
  return { id, kind: parts[2], status: parts[3], attempts: Number(parts[4]) };
}
function parseWatch(stdout) {
  const snap = { queued: 0, waitSeconds: null, queuedAlert: false, oldest: null, expired: 0, terminal: [] };
  let sawQ = false, sawE = false;
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const p = line.split('|');
    if (p[0] === 'q' && !sawQ && p.length === 4 && /^\d+$/.test(p[1]) && (p[2] === '' || /^\d+$/.test(p[2])) && (p[3] === 'yes' || p[3] === 'no')) {
      snap.queued = Number(p[1]); snap.waitSeconds = p[2] === '' ? null : Number(p[2]); snap.queuedAlert = p[3] === 'yes'; sawQ = true;
    } else if (p[0] === 'e' && !sawE && p.length === 2 && /^\d+$/.test(p[1])) { snap.expired = Number(p[1]); sawE = true; }
    else if ((p[0] === 'd' || p[0] === 't') && p.length === 5) {
      const row = rowOf(p);
      const bad = !row || (p[0] === 'd' ? row.status !== 'queued' || snap.oldest : row.status !== 'cancelled' && row.status !== 'failed');
      if (bad) return null;
      if (p[0] === 'd') snap.oldest = row; else snap.terminal.push(row);
    } else return null;
  }
  if (!sawQ || !sawE || (snap.queuedAlert && (snap.waitSeconds == null || !snap.oldest))) return null;
  return snap;
}
function parseLogTail(text) {
  if (!text) return null;
  const last = text.split(/\r?\n/).filter((line) => line.trim()).at(-1);
  if (!last) return null;
  try {
    const obj = JSON.parse(last);
    const jobId = typeof obj.job_id === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(obj.job_id) ? obj.job_id : '';
    return { jobId, status: typeof obj.status === 'string' ? obj.status : '' };
  } catch { return null; }
}
function classifyPorts(stdout) {
  let parsed;
  try { parsed = JSON.parse(String(stdout ?? '').trim()); } catch { return 'bad'; }
  const binds = parsed?.['5432/tcp'];
  if (!Array.isArray(binds) || binds.length === 0) return 'bad';
  const local = new Set(['127.0.0.1', '0.0.0.0', '::', '::1', '']);
  if (!binds.every((bind) => bind && String(bind.HostPort) === '55322')) return 'port';
  if (!binds.every((bind) => bind && local.has(bind.HostIp))) return 'bind';
  return 'ok';
}
function persist(io, state) {
  try { io.writeState(JSON.stringify(state)); } catch { /* 状态写失败时本轮告警仍然返回。 */ }
}
function arm(slot, active, now, line, lines) {
  if (!active) { slot.on = false; slot.last = 0; return; }
  if (!slot.on || now - slot.last >= DEBOUNCE_MS) { slot.on = true; slot.last = now; lines.push(line); }
}
function applyTerminal(state, rows, now, lines) {
  const seen = {};
  for (const [id, at] of Object.entries(state.seen)) {
    if (UUID.test(id) && typeof at === 'number' && now - at < DAY_MS) seen[id] = at;
  }
  for (const row of rows) {
    if (seen[row.id] != null) continue;
    seen[row.id] = now;
    lines.push(`[trial-watch] cancelled/failed：id=${row.id.slice(0, 8)} kind=${row.kind} status=${row.status} attempts=${row.attempts}`);
  }
  state.seen = seen;
}
function applyLog(state, now, text, lines) {
  const tail = parseLogTail(text);
  const hot = Boolean(tail?.jobId && (tail.status === 'network_error' || tail.status === '404'));
  if (!hot || !tail) { state.spin = { job: '', since: 0, on: false, last: 0 }; return; }
  if (state.spin.job !== tail.jobId) state.spin = { job: tail.jobId, since: now, on: false, last: 0 };
  if (now - state.spin.since < SPIN_MS) { state.spin.on = false; state.spin.last = 0; return; }
  arm(state.spin, true, now, `[trial-watch] complete 空转：job ${tail.jobId} 持续 ${tail.status} ≥ 3min，主循环可能已堵。`, lines);
}
function unreachable(io, state, now) {
  const lines = [];
  if (!state.dbAlerted) { lines.push('[trial-watch] db: unreachable'); state.dbAlerted = true; }
  applyLog(state, now, io.readWorkerLog(), lines);
  persist(io, state);
  return { code: 1, lines, down: true };
}
export function runOnce(env, io) {
  const target = checkDbTarget(env.SUPABASE_DB_URL);
  if (!target.ok) return { code: 1, lines: [`[trial-watch] config: ${target.reason}`], down: false };
  if (env.DOCKER_HOST && !/^(unix:|npipe:)/i.test(env.DOCKER_HOST)) {
    return { code: 1, lines: ['[trial-watch] config: docker-host'], down: false };
  }
  assertWatchSql(WATCH_SQL);
  const now = io.now();
  const state = loadState(io.readState());
  state.leaseSeconds = io.leaseSeconds ?? null;
  const inspected = io.spawn(INSPECT, null);
  if (!inspected || inspected.status !== 0) return unreachable(io, state, now);
  const ports = classifyPorts(inspected.stdout);
  if (ports === 'bad') return unreachable(io, state, now);
  if (ports !== 'ok') return { code: 1, lines: [`[trial-watch] config: ${ports}`], down: false };
  const queried = io.spawn(['exec', '-i', CONTAINER, ...PSQL], WATCH_SQL);
  if (!queried || queried.status !== 0) return unreachable(io, state, now);
  const snap = parseWatch(queried.stdout);
  if (!snap) return unreachable(io, state, now);
  const lines = [];
  const queued = snap.queuedAlert && snap.oldest && snap.waitSeconds != null
    ? `[trial-watch] queued 堵塞：最老任务已等 ${snap.waitSeconds}s（id=${snap.oldest.id}, kind=${snap.oldest.kind}）。worker 可能卡在 completeJob。`
    : '';
  arm(state.queued, queued !== '', now, queued, lines);
  arm(state.lease, snap.expired > 0, now, `[trial-watch] 租约过期仍 running：${snap.expired} 条 claim 已过期。`, lines);
  applyTerminal(state, snap.terminal, now, lines);
  applyLog(state, now, io.readWorkerLog(), lines);
  state.dbAlerted = false;
  persist(io, state);
  return { code: lines.length > 0 ? 2 : 0, lines, down: false };
}
function watchInterval(raw) {
  if (raw == null || String(raw).trim() === '') return 60000;
  return /^\d+$/.test(String(raw).trim()) && Number(raw) >= 1000 && Number(raw) <= 3600000 ? Number(raw) : null;
}
export async function runLoop(env, io, opts) {
  for (;;) {
    if (opts.signal?.aborted) return 0;
    const result = await runOnce(env, io);
    for (const line of result.lines) io.emit?.(line);
    if (opts.once || opts.signal?.aborted) return result.code;
    const interval = watchInterval(env.WATCH_INTERVAL_MS);
    if (interval == null) { io.emit?.('[trial-watch] config: interval'); return 1; }
    if (!io.sleep) throw new Error('sleep');
    await io.sleep(result.down ? backoffMs(true, interval) : interval);
    if (opts.signal?.aborted) return result.code;
  }
}
function dockerArgsAllowed(args, input) {
  if (args.length === INSPECT.length && args.every((part, i) => part === INSPECT[i])) return true;
  if (args[0] !== 'exec' || args[1] !== '-i' || args[2] !== CONTAINER) return false;
  if (args.slice(3).join(' ') !== PSQL.join(' ')) return false;
  try { assertWatchSql(input); } catch { return false; }
  return true;
}
function readTail(file) {
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, 8192);
    const buf = Buffer.alloc(len);
    const fh = fs.openSync(file, 'r');
    try { fs.readSync(fh, buf, 0, len, Math.max(0, size - len)); } finally { fs.closeSync(fh); }
    return buf.toString('utf8');
  } catch { return null; }
}
function realIo(env, signal) {
  let leaseSeconds = null;
  try { leaseSeconds = readWorkerLeaseSeconds(fs.readFileSync(path.join(REPO, 'tools/bridge-worker/worker.mjs'), 'utf8')); } catch { leaseSeconds = null; }
  const dir = (env.BRIDGE_WT_DIR ?? '').trim() || DEFAULT_WT;
  const stateFile = path.join(os.tmpdir(), 'laoji-trial-queue-watch', 'state.json');
  const sleep = (ms) => new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
  return {
    leaseSeconds,
    now: () => Date.now(),
    spawn(args, input) {
      if (!dockerArgsAllowed(args, input)) return { status: 1, stdout: '' };
      try {
        const result = spawnSync('docker', args, { input: input ?? undefined, encoding: 'utf8', windowsHide: true, shell: false, timeout: 20000, maxBuffer: 1024 * 1024 });
        return { status: result.status, stdout: result.stdout ?? '' };
      } catch { return { status: 1, stdout: '' }; }
    },
    readWorkerLog: () => readTail(path.join(dir, 'bridge-worker.log')),
    readState: () => { try { return fs.readFileSync(stateFile, 'utf8'); } catch { return null; } },
    writeState(text) { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, text); },
    emit(line) {
      console.error(line);
      try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, 'trial-watch.log'), `${line}\n`); } catch { /* 控制台已输出。 */ }
    },
    sleep,
  };
}
function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}
async function main(argv, env) {
  const args = argv.slice(2);
  const ac = new AbortController();
  const io = realIo(env, ac.signal);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--once')) { io.emit('[trial-watch] config: args'); return 1; }
  process.once('SIGINT', () => ac.abort());
  return runLoop(env, io, { once: args[0] === '--once', signal: ac.signal });
}
if (ranAsCli()) main(process.argv, process.env).then((code) => process.exit(code)).catch(() => { console.error('[trial-watch] db: unreachable'); process.exit(1); });
