#!/usr/bin/env node
/** Print-only removal list. No write SQL. bridge_job has no user_id (0019-0024); ids only from acc-e2e-jobs.json.
 * Snapshot writes takenAt and refuses to overwrite an existing file. list/verify require takenAt <= jobs.startedAt.
 * If the boss uses the app during the acceptance window, counts change and the result is NOT SAFE by design — don't delete, report separately.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COUNT_KEYS = ['categories', 'spaces', 'conversations', 'events', 'llm_call_log', 'quota_usage'];
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[a-z0-9._+-]+@[a-z0-9.-]+$/i;
const WRITE = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy|call|merge|execute)\b/i;
const TABLES = ['space', 'category', 'entry', 'conversation', 'message', 'upload_file', 'ai_task', 'job_card', 'ppt_project', 'export_job', 'quota_reservation', 'llm_call_log', 'event', 'config_audit_log'];
const tableOf = (key) => (key === 'categories' ? 'category' : key === 'spaces' ? 'space' : key === 'conversations' ? 'conversation' : key === 'events' ? 'event' : key);
/** Usage docs. Boss activity during the acceptance window changes counts; that verdict is NOT SAFE by design. */
export const USAGE = [
  'usage: node acc-cleanup-list.mjs snapshot|list|verify --boss-email a@b.c --jobs acc-e2e-jobs.json --snapshot acc-e2e-snapshot.json',
  'snapshot writes takenAt and refuses to overwrite an existing snapshot file. list and verify require takenAt <= jobs.startedAt.',
  "If the boss uses the app during the acceptance window, counts change and the result is NOT SAFE by design — don't delete, report separately.",
].join('\n');

/** Baseline is the run-start snapshot — never hardcode boss row counts. */
export function baselineFromSnapshot(snapshot) {
  const counts = snapshot?.counts ?? {};
  const bridgeJobIds = snapshot?.bridgeJobIds ?? [];
  const out = { bridge_jobs: bridgeJobIds.length };
  for (const key of COUNT_KEYS) out[key] = Number(counts[key] ?? 0);
  return Object.freeze(out);
}

/** @param {string} snapPath @param {(path: string) => boolean} [existsSync] */
export function assertSnapshotNew(snapPath, existsSync = fs.existsSync) {
  if (existsSync(snapPath)) throw new Error('snapshot exists; refuse overwrite');
}
/** @param {{ counts: Record<string, number>, bridgeIds: readonly string[] }} parsed @param {string} takenAt */
export function snapshotBody(parsed, takenAt) {
  const at = String(takenAt ?? '').trim();
  if (!Number.isFinite(Date.parse(at))) throw new Error('takenAt required');
  return `${JSON.stringify({ counts: parsed.counts, bridgeJobIds: parsed.bridgeIds, bridgeTotal: parsed.bridgeIds.length, takenAt: at }, null, 2)}\n`;
}
/** @param {string} snapPath @param {string} body @param {{ existsSync: (path: string) => boolean, writeFileSync: (path: string, body: string, options?: { flag?: string }) => void }} [io] */
export function writeSnapshot(snapPath, body, io = fs) {
  assertSnapshotNew(snapPath, (p) => io.existsSync(p));
  try {
    io.writeFileSync(snapPath, body, { flag: 'wx' });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'EEXIST') throw new Error('snapshot exists; refuse overwrite');
    throw err;
  }
}
/** Empty when snapshot.takenAt <= startedAt (jobs.startedAt). Otherwise a NOT SAFE reason. @param {{ takenAt?: string }} snapshot @param {string} startedAt */
export function takenAtOrderReason(snapshot, startedAt) {
  const takenAt = typeof snapshot?.takenAt === 'string' ? Date.parse(snapshot.takenAt) : NaN;
  const start = Date.parse(String(startedAt ?? ''));
  if (!Number.isFinite(takenAt)) return 'snapshot takenAt missing';
  if (!Number.isFinite(start) || takenAt > start) return 'snapshot takenAt after jobs.startedAt';
  return '';
}

export function assertReadOnly(sql) {
  if (WRITE.test(sql) || !sql.startsWith('set default_transaction_read_only = on;\n') || !sql.includes('\nrollback;\n')) throw new Error('readonly sql rejected');
}
function literal(value) {
  if (!EMAIL.test(value) && !UUID.test(value)) throw new Error('readonly sql rejected');
  return `'${String(value).toLowerCase()}'`;
}
/** @param {string} bossEmail @param {readonly string[]} jobIds */
export function readSql(bossEmail, jobIds) {
  if (!EMAIL.test(bossEmail) || /^acc-e2e-\d+-/.test(bossEmail)) throw new Error('boss email refused');
  const boss = literal(bossEmail);
  const inn = jobIds.length ? jobIds.map(literal).join(',') : 'null';
  const users = "select id from auth.users where email like 'acc-e2e-%'";
  const counts = COUNT_KEYS.map((key) => `select 'bcount|${key}|' || count(*)::text from ${tableOf(key)} where user_id = (select id from auth.users where email = ${boss});`).join('\n');
  const rows = TABLES.map((table) => `select 'row|${table}|' || id::text from ${table} where user_id in (${users});`).join('\n');
  const sql = [
    'set default_transaction_read_only = on;', 'begin;', 'set local transaction_read_only = on;',
    `select 'user|' || id::text || '|' || email from auth.users where email like 'acc-e2e-%';`,
    `select 'boss|' || id::text from auth.users where email = ${boss};`, counts,
    `select 'bridge|' || id::text || '|' || status || '|' || to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from bridge_job where id in (${inn});`,
    `select 'bridge_id|' || id::text from bridge_job; select 'open|' || count(*)::text from bridge_job where status in ('queued', 'running');`,
    `select 'obj|' || bucket_id || '|' || name from storage.objects where bucket_id in ('avatars', 'uploads', 'ppt', 'exports') and split_part(name, '/', 1) in (select id::text from auth.users where email like 'acc-e2e-%');`,
    `select 'obj|uploads|' || storage_key from upload_file where user_id in (${users}); select 'obj|exports|' || file_key from export_job where file_key is not null and user_id in (${users}); select 'obj|ppt|' || file_key from ppt_project where file_key is not null and user_id in (${users});`,
    `select 'row|profile|' || id::text from profile where email like 'acc-e2e-%';`, rows,
    `select 'row|quota_usage|' || user_id::text || '|' || date::text || '|' || key from quota_usage where user_id in (${users}); select 'row|otp_send_log|' || id::text from otp_send_log where email like 'acc-e2e-%'; select 'row|otp_verify_attempt|' || id::text from otp_verify_attempt where email like 'acc-e2e-%'; select 'row|invite_whitelist|' || email from invite_whitelist where email like 'acc-e2e-%';`,
    `select 'auth|' || id::text || '|' || email from auth.users where email like 'acc-e2e-%'; select 'prefix|auth|' || count(*)::text from auth.users where email like 'acc-e2e-%'; select 'prefix|profile|' || count(*)::text from profile where email like 'acc-e2e-%';`,
    'rollback;', '',
  ].join('\n');
  assertReadOnly(sql);
  return sql;
}
/** @param {string} stdout */
export function parseTagged(stdout) {
  const out = { users: [], bossId: '', counts: {}, bridges: [], bridgeIds: [], open: 0, objects: [], rows: [], auth: [], prefix: {} };
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const p = line.split('|'); const tag = p[0];
    if (tag === 'user' && p[1] && p[2]) out.users.push({ id: p[1], email: p[2] });
    else if (tag === 'boss' && p[1]) out.bossId = p[1]; else if (tag === 'bcount' && p[1]) out.counts[p[1]] = Number(p[2] ?? 'NaN');
    else if (tag === 'bridge' && p[1]) out.bridges.push({ id: p[1], status: p[2] ?? '', createdAt: p[3] ?? '' });
    else if (tag === 'bridge_id' && p[1]) out.bridgeIds.push(p[1]); else if (tag === 'open') out.open = Number(p[1] ?? 'NaN');
    else if (tag === 'obj') out.objects.push(`${p[1] ?? ''}|${p.slice(2).join('|')}`); else if (tag === 'row') out.rows.push(`${p[1] ?? ''}|${p.slice(2).join('|')}`);
    else if (tag === 'auth') out.auth.push(`${p[1] ?? ''}|${p[2] ?? ''}`); else if (tag === 'prefix' && p[1]) out.prefix[p[1]] = Number(p[2] ?? 'NaN');
    else return { ok: false, ...out };
  }
  return { ok: true, ...out };
}
/** @param {string} stdout @param {{ phase: 'list' | 'verify', jobIds: readonly string[], windowStart: string, windowEnd: string, snapshot: { counts: Record<string, number>, bridgeJobIds: readonly string[], takenAt?: string } }} ctx */
export function reportFromPsql(stdout, ctx) {
  const parsed = parseTagged(stdout);
  const baseline = baselineFromSnapshot(ctx.snapshot);
  const reasons = [];
  if (!parsed.ok) reasons.push('psql parse');
  const order = takenAtOrderReason(ctx.snapshot, ctx.windowStart);
  if (order) reasons.push(order);
  const start = Date.parse(ctx.windowStart) - 2_000;
  const end = Date.parse(ctx.windowEnd) + 2_000;
  const byId = new Map(parsed.bridges.map((row) => [row.id, row]));
  for (const id of ctx.jobIds) {
    const row = byId.get(id); const at = row ? Date.parse(row.createdAt) : NaN;
    if (!row) reasons.push(`missing ${id}`);
    else if (!TERMINAL.has(row.status)) reasons.push(`not terminal ${id} ${row.status}`);
    else if (!(at >= start && at <= end)) reasons.push(`window ${id}`);
  }
  const before = new Set(ctx.snapshot.bridgeJobIds);
  const fresh = parsed.bridgeIds.filter((id) => !before.has(id));
  if (fresh.length !== ctx.jobIds.length || !ctx.jobIds.every((id) => fresh.includes(id))) reasons.push('bridge diff mismatch');
  if (parsed.open !== 0) reasons.push('worker not idle');
  for (const key of COUNT_KEYS) {
    if (parsed.counts[key] !== ctx.snapshot.counts[key]) reasons.push(`boss ${key}`);
  }
  if (ctx.snapshot.bridgeJobIds.length !== baseline.bridge_jobs) reasons.push('baseline bridge_jobs');
  if (!ctx.snapshot.bridgeJobIds.every((id) => parsed.bridgeIds.includes(id))) reasons.push('snapshot job missing');
  if (ctx.phase === 'verify' && (parsed.prefix.auth !== 0 || parsed.prefix.profile !== 0)) reasons.push('prefix remains');
  const safe = reasons.length === 0;
  const text = [
    'T85-ACC-e2e-a removal list', `verdict: ${safe ? 'SAFE' : 'NOT SAFE'}`, 'action: none', `reasons: ${reasons.join('; ') || 'none'}`,
    'step 1 bridge_job by acc-e2e-jobs.json ids; terminal and inside the run window; worker idle',
    ...ctx.jobIds.map((id) => `  ${id} ${byId.get(id)?.status ?? 'absent'} ${byId.get(id)?.createdAt ?? ''}`),
    `  open: ${parsed.open}`, `  fresh: ${fresh.join(',')}`,
    'step 2 storage avatars uploads ppt exports', ...parsed.objects.map((row) => `  ${row}`),
    'step 3 tables by user_id or acc-e2e- email; bridge_job only by the ids above', ...parsed.rows.map((row) => `  ${row}`),
    'step 4 auth.users', ...parsed.auth.map((row) => `  ${row}`), 'step 5 prefix counts and boss snapshot',
    `  prefix auth ${parsed.prefix.auth ?? 'na'} profile ${parsed.prefix.profile ?? 'na'}`,
    ...COUNT_KEYS.map((key) => `  boss ${key} live ${parsed.counts[key] ?? 'na'} snapshot ${ctx.snapshot.counts[key] ?? 'na'} baseline ${baseline[key]}`),
    `  snapshot bridge ids still present: ${ctx.snapshot.bridgeJobIds.every((id) => parsed.bridgeIds.includes(id))}`,
    `  baseline bridge_jobs ${baseline.bridge_jobs}`,
    `  snapshot takenAt ${ctx.snapshot?.takenAt || 'missing'} jobs.startedAt ${ctx.windowStart || 'missing'}`, '',
  ].join('\n');
  return { safe, text };
}
function arg(argv, name) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? '' : ''; }
function psql(sql) {
  assertReadOnly(sql);
  const run = spawnSync('docker', ['exec', '-i', 'supabase_db_laoji', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t', '--no-password'], { input: sql, encoding: 'utf8' });
  if (run.status !== 0) throw new Error('readonly psql failed');
  return run.stdout ?? '';
}
function main() {
  const argv = process.argv.slice(2); const phase = argv[0];
  if (phase !== 'snapshot' && phase !== 'list' && phase !== 'verify') {
    process.stderr.write(`${USAGE}\n`);
    process.exit(2);
  }
  const bossEmail = (process.env.ACC_BOSS_EMAIL ?? arg(argv, '--boss-email')).trim().toLowerCase();
  const jobsPath = arg(argv, '--jobs') || 'acc-e2e-jobs.json'; const snapPath = arg(argv, '--snapshot') || 'acc-e2e-snapshot.json';
  if (phase === 'snapshot') {
    try { assertSnapshotNew(snapPath); }
    catch (err) { process.stderr.write(`${err instanceof Error ? err.message : 'snapshot exists; refuse overwrite'}\naction: none\n`); process.exit(2); }
  }
  const jobs = phase === 'snapshot' ? { jobs: [] } : JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
  const jobIds = (jobs.jobs ?? []).map((row) => String(row.id ?? ''));
  const stdout = psql(readSql(bossEmail, phase === 'snapshot' ? [] : jobIds));
  if (phase === 'snapshot') {
    const parsed = parseTagged(stdout); if (!parsed.ok) throw new Error('psql parse');
    const body = snapshotBody(parsed, new Date().toISOString());
    try { writeSnapshot(snapPath, body); }
    catch (err) { process.stderr.write(`${err instanceof Error ? err.message : 'snapshot exists; refuse overwrite'}\naction: none\n`); process.exit(2); }
    process.stdout.write(`snapshot written ${parsed.bridgeIds.length} bridge_job ids\naction: none\n`); return;
  }
  const report = reportFromPsql(stdout, { phase, jobIds, windowStart: String(jobs.startedAt ?? ''), windowEnd: arg(argv, '--window-end') || String(jobs.updatedAt ?? ''), snapshot: JSON.parse(fs.readFileSync(snapPath, 'utf8')) });
  process.stdout.write(report.text); process.exit(report.safe ? 0 : 2);
}
const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry === fileURLToPath(import.meta.url)) main();