/** Local perf seed, cleanup, API samples, and first-screen timing. Node built-ins only. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const TAG = 't72-perf';
export const EMAIL = 't72-perf@example.com';
export const USER_ID = '72040000-0000-4000-8000-000000000004';
export const SPACE = { main: { id: '72040000-0000-4000-8000-0000000000a1', name: 't72-perf', cat: '72040000-0000-4000-8000-0000000000b1' }, exp: { id: '72040000-0000-4000-8000-0000000000a2', name: 't72-exp', cat: '72040000-0000-4000-8000-0000000000b2' } };
const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function flag(argv, name) {
  const eq = argv.find((arg) => arg.startsWith(`${name}=`)); if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined;
}
export function intFlag(argv, name, fallback, min, max) {
  const raw = flag(argv, name); if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error(`bad ${name}`);
  return Number(raw);
}
export function hostOf(raw) {
  const text = String(raw ?? '').trim(); if (!text) return '';
  try {
    if (!/^postgres(?:ql)?:/i.test(text)) return new URL(text).hostname;
    const match = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(text);
    return match ? (match[1].startsWith('[') ? match[1].slice(1, -1) : match[1]) : '';
  } catch { return ''; }
}
/** null when allowed. Production markers refuse before any connection. */
export function refuseReason(env, urls, argv) {
  if (env.VERCEL_ENV === 'production') return 'VERCEL_ENV=production';
  const app = env.APP_ENV;
  if (app === 'production' || app === 'prod') return 'APP_ENV=production';
  const ref = env.PROD_PROJECT_REF ?? '', blob = urls.join('\n');
  if (/^[a-z0-9]{20}$/.test(ref) && blob.toLowerCase().includes(ref.toLowerCase())) return 'PROD_PROJECT_REF';
  if (/production|\/\/prod[.-]/i.test(blob)) return 'production-marker';
  if (app !== 'dev' && app !== 'staging') return 'APP_ENV-not-dev-or-staging';
  if (!urls.length) return 'bad-url';
  const staging = app === 'staging' && flag(argv, '--target') === 'staging';
  for (const raw of urls) { const host = hostOf(raw); if (!host) return 'bad-url'; if (!LOCAL.has(host) && !staging) return 'non-local'; }
  return null;
}
export function assertSafe(env, urls, argv) { const reason = refuseReason(env, urls, argv); if (reason) throw new Error(`refuse: ${reason}`); }
export function entryDeletePath() { return `entry?tags=cs.%7B${TAG}%7D`; }
export function cleanupPlan(rows, tag = TAG) {
  const drop = [], kept = []; for (const row of rows) (Array.isArray(row.tags) && row.tags.includes(tag) ? drop : kept).push(row.id); return { drop, kept };
}
export function splitCounts(count) {
  if (!Number.isInteger(count) || count < 1 || count > 10000) throw new Error('bad count');
  const exp = Math.min(1000, count); return { exp, main: count - exp };
}
export function percentile(sorted, p) {
  if (!sorted.length) return null; return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
export function summarize(samples) {
  const ok = samples.filter((sample) => sample.ok).map((sample) => sample.ms).sort((a, b) => a - b), n = samples.length, errors = n - ok.length;
  return { samples: n, errors, error_rate: n ? Number((errors / n).toFixed(4)) : 1, p50: percentile(ok, 50), p75: percentile(ok, 75), p95: percentile(ok, 95) };
}
const originOf = (raw) => new URL(raw).origin;
function svcHeaders(env, extra) { return { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json', ...extra }; }
function targets(env, extra = []) { return [env.SUPABASE_URL ?? '', ...(env.SUPABASE_DB_URL ? [env.SUPABASE_DB_URL] : []), ...extra]; }
async function rest(env, rel, init = {}, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`${originOf(env.SUPABASE_URL)}/rest/v1/${rel}`, { ...init, headers: svcHeaders(env, init.headers) });
  if (!res.ok && res.status !== 416) throw new Error(`db ${res.status}`);
  return res;
}
function countOf(res) {
  const match = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '');
  return match ? Number(match[1]) : res.status === 416 ? 0 : null;
}
async function countWhere(env, filter, fetchImpl = globalThis.fetch) {
  const n = countOf(await rest(env, `entry?select=id&${filter}`, { headers: { Prefer: 'count=exact', Range: '0-0' } }, fetchImpl));
  if (n == null) throw new Error('count');
  return n;
}
export async function deleteTagged(env, fetchImpl = globalThis.fetch, argv = []) {
  assertSafe(env, [env.SUPABASE_URL ?? ''], argv);
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('missing-key');
  const rel = entryDeletePath();
  if (!rel.includes(TAG)) throw new Error('filter');
  const res = await rest(env, rel, { method: 'DELETE', headers: { Prefer: 'return=minimal,count=exact' } }, fetchImpl);
  return { deleted: countOf(res) };
}
async function authAdmin(env, method, rel, body) {
  return fetch(`${originOf(env.SUPABASE_URL)}/auth/v1${rel}`, { method, headers: svcHeaders(env), body: body === undefined ? undefined : JSON.stringify(body) });
}
async function ensureUser(env) {
  const password = `Pw-${crypto.randomUUID()}`;
  const got = await authAdmin(env, 'GET', `/admin/users/${USER_ID}`);
  if (got.status === 200) {
    const current = await got.json(), email = current?.email ?? current?.user?.email;
    if (email && email !== EMAIL) throw new Error('refuse: user-email');
    const updated = await authAdmin(env, 'PUT', `/admin/users/${USER_ID}`, { password, email_confirm: true });
    if (!updated.ok) throw new Error(`auth ${updated.status}`);
  } else {
    const err = await got.json().catch(() => null);
    if (!(got.status === 404 || /not_found/i.test(String(err?.error_code ?? err?.msg ?? '')))) throw new Error(`auth ${got.status}`);
    const created = await authAdmin(env, 'POST', '/admin/users', { id: USER_ID, email: EMAIL, password, email_confirm: true });
    if (!created.ok) throw new Error(`auth ${created.status}`);
  }
  const saved = await fetch(`${originOf(env.SUPABASE_URL)}/rest/v1/profile?on_conflict=id`, { method: 'POST', headers: svcHeaders(env, { Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify({ id: USER_ID, email: EMAIL, agreed_terms_version: '2026-10-v1', agreed_at: new Date().toISOString(), onboarded: true }) });
  if (!saved.ok) throw new Error(`db ${saved.status}`);
  return password;
}
async function ensureRow(env, table, id, body) {
  const rows = await (await rest(env, `${table}?id=eq.${id}&select=user_id`)).json();
  if (rows[0] && rows[0].user_id !== USER_ID) throw new Error('refuse: space-owner');
  if (!rows[0]) await rest(env, table, { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(body) });
}
async function ensureSpace(env, space) {
  await ensureRow(env, 'space', space.id, { id: space.id, user_id: USER_ID, name: space.name, type: 'custom' });
  await ensureRow(env, 'category', space.cat, { id: space.cat, space_id: space.id, user_id: USER_ID, name: space.name });
}
async function raiseExportQuota(env) {
  const rows = await (await rest(env, `quota_config?key=eq.export_daily&user_id=eq.${USER_ID}&select=id`)).json();
  if (rows[0]?.id) {
    await rest(env, `quota_config?id=eq.${rows[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ default_value: 10000 }) });
    return;
  }
  await rest(env, 'quota_config', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ key: 'export_daily', default_value: 10000, user_id: USER_ID }) });
}
function entryBody(index, space) {
  const n = String(index + 1).padStart(5, '0');
  return { user_id: USER_ID, space_id: space.id, category_id: space.cat, title: `性能种子 ${n} 索引`, content_md: `索引 ${n}`, tags: [TAG], source_type: 'manual', status: 'active', embedding_status: 'done', key_points: [] };
}
export async function accessToken(env, argv = []) {
  assertSafe(env, targets(env), argv);
  if (!env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('missing-key');
  const password = await ensureUser(env);
  const res = await fetch(`${originOf(env.SUPABASE_URL)}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password }) });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.access_token !== 'string') throw new Error(`auth ${res.status}`);
  return data.access_token;
}
export async function runSeed(env, argv) {
  assertSafe(env, targets(env), argv);
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('missing-key');
  const count = intFlag(argv, '--count', 10000, 1, 10000), batch = intFlag(argv, '--batch', 200, 1, 500), alive = 'deleted_at=is.null';
  const before = await countWhere(env, alive);
  await ensureUser(env); await ensureSpace(env, SPACE.exp); await ensureSpace(env, SPACE.main); await raiseExportQuota(env);
  const want = splitCounts(count), tag = `tags=cs.%7B${TAG}%7D&${alive}`;
  const plan = [[SPACE.exp, want.exp, await countWhere(env, `${tag}&space_id=eq.${SPACE.exp.id}`)], [SPACE.main, want.main, await countWhere(env, `${tag}&space_id=eq.${SPACE.main.id}`)]];
  let wrote = 0;
  for (const [space, need, have] of plan) {
    for (let offset = 0, add = Math.max(0, need - have); offset < add; offset += batch) {
      const size = Math.min(batch, add - offset);
      await rest(env, 'entry', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(Array.from({ length: size }, (_, i) => entryBody(have + offset + i, space))) });
      wrote += size;
    }
  }
  return { total_before: before, total_after: await countWhere(env, alive), wrote, tagged: await countWhere(env, tag), count };
}
async function removeStorage(env, fetchImpl) {
  const listed = await fetchImpl(`${originOf(env.SUPABASE_URL)}/storage/v1/object/list/exports`, { method: 'POST', headers: svcHeaders(env), body: JSON.stringify({ prefix: `${USER_ID}/`, limit: 1000 }) });
  if (!listed.ok) return;
  const files = await listed.json(), paths = Array.isArray(files) ? files.map((file) => `${USER_ID}/${file.name}`) : [];
  if (!paths.length) return;
  const removed = await fetchImpl(`${originOf(env.SUPABASE_URL)}/storage/v1/object/exports`, { method: 'DELETE', headers: svcHeaders(env), body: JSON.stringify({ prefixes: paths }) });
  if (!removed.ok) process.stderr.write(`storage: fail ${removed.status}\n`);
}
export async function runCleanup(env, argv = [], fetchImpl = globalThis.fetch) {
  assertSafe(env, targets(env), argv);
  const alive = 'deleted_at=is.null', untagged = `tags=not.cs.%7B${TAG}%7D&${alive}`, taggedFilter = `tags=cs.%7B${TAG}%7D&${alive}`;
  const beforeUntagged = await countWhere(env, untagged, fetchImpl), before = await countWhere(env, alive, fetchImpl), taggedBefore = await countWhere(env, taggedFilter, fetchImpl);
  const { deleted } = await deleteTagged(env, fetchImpl, argv);
  const afterUntagged = await countWhere(env, untagged, fetchImpl);
  if (afterUntagged !== beforeUntagged) throw new Error('refuse: untagged-changed');
  const tagged = await countWhere(env, taggedFilter, fetchImpl);
  const quiet = { method: 'DELETE', headers: { Prefer: 'return=minimal' } };
  await rest(env, `export_job?user_id=eq.${USER_ID}&space_id=eq.${SPACE.exp.id}`, quiet, fetchImpl).catch(() => {});
  await removeStorage(env, fetchImpl);
  for (const space of [SPACE.exp, SPACE.main]) await rest(env, `space?id=eq.${space.id}&user_id=eq.${USER_ID}`, quiet, fetchImpl).catch(() => {});
  if ((await countWhere(env, `user_id=eq.${USER_ID}&${alive}`, fetchImpl)) === 0) await fetchImpl(`${originOf(env.SUPABASE_URL)}/auth/v1/admin/users/${USER_ID}`, { method: 'DELETE', headers: svcHeaders(env) }).catch(() => {});
  return { total_before: before, total_after: await countWhere(env, alive, fetchImpl), deleted_tagged: deleted ?? taggedBefore - tagged, tagged_after: tagged, untagged_before: beforeUntagged, untagged_after: afterUntagged };
}
async function timed(url, init) {
  const t0 = performance.now();
  try { return { res: await fetch(url, { ...init, signal: AbortSignal.timeout(180000) }), ms: performance.now() - t0 }; }
  catch { return { res: null, ms: performance.now() - t0 }; }
}
const bearer = (token, json) => ({ authorization: `Bearer ${token}`, ...(json ? { 'content-type': 'application/json' } : {}) });
async function series(name, n, fn) {
  const samples = [];
  for (let i = 0; i < n; i += 1) { samples.push(await fn()); if ((i + 1) % 10 === 0) process.stderr.write(`${name} ${i + 1}/${n}\n`); }
  return summarize(samples);
}
async function sampleExport(base, token, tries = 0) {
  if (tries > 8) return { ok: false, ms: 0 };
  const t0 = performance.now();
  const posted = await timed(`${base}/api/v1/exports`, { method: 'POST', headers: bearer(token, true), body: JSON.stringify({ scope: 'space', space_id: SPACE.exp.id }) });
  if (posted.res?.status === 429) { await sleep(Math.min(Math.max(Number(posted.res.headers.get('retry-after') || '2'), 1), 60) * 1000); return sampleExport(base, token, tries + 1); }
  if (posted.res?.status !== 202) return { ok: false, ms: performance.now() - t0 };
  const job = await posted.res.json().catch(() => null);
  if (typeof job?.id !== 'string') return { ok: false, ms: performance.now() - t0 };
  for (const deadline = t0 + 180000; performance.now() < deadline; ) {
    await sleep(2000);
    const poll = await timed(`${base}/api/v1/exports/${job.id}`, { headers: bearer(token, false) });
    if (poll.res?.status === 429) continue;
    const body = await poll.res?.json().catch(() => null);
    if (body?.status === 'succeeded' || body?.status === 'failed') return { ok: body.status === 'succeeded', ms: performance.now() - t0 };
  }
  return { ok: false, ms: performance.now() - t0 };
}
export async function runBench(env, argv) {
  const base = flag(argv, '--base');
  if (!base) throw new Error('refuse: bad-url');
  assertSafe(env, targets(env, [base]), argv);
  const n = intFlag(argv, '--samples', 100, 100, 500), expN = intFlag(argv, '--export-samples', n, 1, n), token = await accessToken(env, argv), root = base.replace(/\/$/, '');
  const search = await series('search', n, async () => { const hit = await timed(`${root}/api/v1/search`, { method: 'POST', headers: bearer(token, true), body: JSON.stringify({ query: '索引', mode: 'keyword', limit: 20 }) }); return { ok: hit.res?.ok === true, ms: hit.ms }; });
  const list = await series('list', n, async () => { const hit = await timed(`${root}/api/v1/entries?limit=20`, { headers: bearer(token, false) }); return { ok: hit.res?.ok === true, ms: hit.ms }; });
  return { search, list, export_1000: await series('export', expN, () => sampleExport(root, token)) };
}
export async function runScreen(env, argv, chromium) {
  const url = flag(argv, '--url');
  if (!url) throw new Error('refuse: bad-url');
  assertSafe(env, [url], argv);
  const n = intFlag(argv, '--samples', 100, 100, 500);
  const browser = await chromium.launch({ headless: true });
  const navs = [], lcps = []; let errors = 0;
  try {
    for (let i = 0; i < n; i += 1) {
      const context = await browser.newContext();
      await context.addInitScript(() => { window.__perfLcp = null; new PerformanceObserver((list) => { const last = list.getEntries().at(-1); if (last) window.__perfLcp = last.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); });
      const page = await context.newPage();
      try {
        await page.goto(url, { waitUntil: 'load', timeout: 30000 });
        await page.waitForTimeout(200);
        const timing = await page.evaluate(() => { const nav = performance.getEntriesByType('navigation')[0]; return { nav: nav && Number.isFinite(nav.duration) ? nav.duration : null, lcp: typeof window.__perfLcp === 'number' ? window.__perfLcp : null }; });
        if (timing.nav == null) errors += 1; else navs.push(timing.nav);
        if (timing.lcp != null) lcps.push(timing.lcp);
      } catch { errors += 1; } finally { await context.close(); }
      if ((i + 1) % 10 === 0) process.stderr.write(`screen ${i + 1}/${n}\n`);
    }
  } finally { await browser.close(); }
  navs.sort((a, b) => a - b); lcps.sort((a, b) => a - b);
  return { samples: n, errors, error_rate: Number((errors / n).toFixed(4)), nav_p75: percentile(navs, 75), lcp_p75: percentile(lcps, 75), lcp_samples: lcps.length };
}
function finish(work) {
  work.then((summary) => { process.stdout.write(`${JSON.stringify(summary)}\n`); process.exit(0); }).catch((error) => {
    const message = error instanceof Error ? error.message : 'fail';
    process.stderr.write(`${message.startsWith('refuse:') ? message : 'perf: fail'}\n`);
    process.exit(message.startsWith('refuse:') ? 2 : 1);
  });
}
export const seedCli = (argv, env) => finish(runSeed(env, argv));
export const cleanupCli = (argv, env) => finish(runCleanup(env, argv));
export const benchCli = (argv, env) => finish(runBench(env, argv));
export const screenCli = (argv, env) => finish(runScreen(env, argv, createRequire(path.join(repo, 'web/package.json'))('@playwright/test').chromium));
