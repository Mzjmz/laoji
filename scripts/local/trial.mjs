#!/usr/bin/env node
/** Local trial. Process env only, except the gitignored bridge token file. Never prints secrets. */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeHeaders } from '../ops/db-lane.mjs';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);
const BLOCKED = new Set(['3000', '3100', '55321', '55322', '55324', '54329', '5432']);
const CLOUD = /(^|\.)supabase\.co$|(^|\.)vercel\.app$|^api\.x\.ai$|^api\.openai\.com$|^api\.deepseek\.com$/i;
const KEY_FOR = { xai: 'XAI_API_KEY', openai: 'OPENAI_API_KEY', deepseek: 'DEEPSEEK_API_KEY' };
const BASE_FOR = { xai: 'XAI_BASE_URL', openai: 'OPENAI_BASE_URL', deepseek: 'DEEPSEEK_BASE_URL' };
const REQUIRED = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
const SECRETS = [...REQUIRED.slice(1), ...Object.values(KEY_FOR), 'LLM_BRIDGE_TOKEN', 'CRON_SECRET', 'PPT_DOWNLOAD_SIGN_SECRET', 'SUPABASE_DB_URL'];
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');
const WORKER = path.resolve(WEB, '../tools/bridge-worker/worker.mjs');
export const BRIDGE_WT_DIR = 'D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial';

export function resolveBridgeDir(argv, env = {}) {
  const args = Array.isArray(argv) ? argv : [];
  let dir = '';
  let saw = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== '--bridge-dir') continue;
    const next = args[++i];
    if (typeof next !== 'string' || next.trim() === '' || next.startsWith('-')) return { error: 'bridge-dir' };
    dir = next;
    saw = true;
  }
  if (saw) return { dir };
  const fromEnv = typeof env?.LAOJI_BRIDGE_DIR === 'string' ? env.LAOJI_BRIDGE_DIR.trim() : '';
  return { dir: fromEnv || BRIDGE_WT_DIR };
}
export function bridgeFiles(dir) {
  return { dir, launcher: path.join(dir, 'launcher.json'), log: path.join(dir, 'bridge-worker.log') };
}
function pidStore(dir) {
  const launcher = path.join(dir, 'launcher.json');
  return {
    readPid() { try { return JSON.parse(readFileSync(launcher, 'utf8')); } catch { return null; } },
    writePid(record) { mkdirSync(dir, { recursive: true }); writeFileSync(launcher, `${JSON.stringify({ owner: record.owner, next: record.next, worker: record.worker })}\n`); },
    clearPid() { try { unlinkSync(launcher); } catch { /* none */ } },
  };
}
const DENY_PIDS = new Set([30012, 32668]);
const blank = (value) => typeof value !== 'string' || value.trim() === '';
const done = (code, text) => ({ code, text: text.endsWith('\n') ? text : `${text}\n` });
const fail = (text) => done(1, text);

export function classifyUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, reason: 'missing' };
  if (/production|\/\/prod[.-]/i.test(text)) return { ok: false, reason: 'production' };
  let url;
  try { url = new URL(text); } catch { return { ok: false, reason: 'parse' }; }
  if (url.username || url.password) return { ok: false, reason: 'userinfo' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (url.port === '3100' || /staging/i.test(url.hostname)) return { ok: false, reason: 'staging' };
  if (CLOUD.test(url.hostname) || !LOCAL.has(url.hostname)) return { ok: false, reason: 'cloud' };
  return { ok: true, origin: url.origin, port: url.port, protocol: url.protocol, pathname: url.pathname, search: url.search, hash: url.hash };
}

export function classifySupabaseUrl(raw, port = '55321') {
  const got = classifyUrl(raw);
  if (!got.ok) return got;
  if (got.protocol !== 'http:') return { ok: false, reason: 'scheme' };
  if ((got.pathname !== '/' && got.pathname !== '') || got.search || got.hash) return { ok: false, reason: 'path' };
  if ((got.port || '80') !== port) return { ok: false, reason: 'port' };
  return { ok: true, origin: got.origin };
}

export function classifyDbUrl(raw, supabasePort = '55321') {
  if (blank(raw)) return { ok: true };
  if (/production|\/\/prod[.-]/i.test(raw)) return { ok: false, reason: 'production' };
  if (/staging|supabase\.co|vercel\.app/i.test(raw)) return { ok: false, reason: /staging/i.test(raw) ? 'staging' : 'cloud' };
  const match = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(raw.trim());
  if (!match) return { ok: false, reason: 'parse' };
  const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
  if (!LOCAL.has(host)) return { ok: false, reason: 'cloud' };
  const api = canonicalSupabasePort(String(supabasePort ?? '')) || '55321';
  const dbPort = match[2] || '5432';
  const expected = api === '55321' ? '55322' : String(Number(api) + 1);
  if (api !== '55321' && dbPort === '55322') return { ok: false, reason: 'port' };
  if (dbPort !== expected) return { ok: false, reason: 'port' };
  return { ok: true };
}

function canonicalSupabasePort(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return '';
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 && n <= 65535 ? String(n) : '';
}

/** `--supabase-port` wins over `LAOJI_SUPABASE_PORT`. Missing both means 55321. */
export function resolveSupabasePort(argv, env = {}) {
  let cli = '';
  let saw = false;
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== '--supabase-port') continue;
    saw = true;
    cli = canonicalSupabasePort(args[i + 1]);
    if (!cli) return { error: 'supabase-port' };
    i += 1;
  }
  if (saw) return { port: cli };
  if (env?.LAOJI_SUPABASE_PORT === undefined) return { port: '55321' };
  const envPort = canonicalSupabasePort(env.LAOJI_SUPABASE_PORT);
  return envPort ? { port: envPort } : { error: 'supabase-port' };
}

export function parseArgs(argv) {
  let port = '3001';
  let fixture;
  let bridge = false;
  let stop = false;
  let supabasePortBad = false;
  let invite;
  let inviteList = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--bridge') { bridge = true; continue; }
    if (arg === '--stop') { stop = true; continue; }
    if (arg === '--invite-list') { inviteList = true; continue; }
    if (arg === '--invite') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) return { error: 'args' };
      invite = argv[(i += 1)];
      continue;
    }
    if (arg === '--port') { port = argv[(i += 1)] ?? ''; continue; }
    if (arg === '--fixture') { fixture = argv[(i += 1)] ?? ''; continue; }
    if (arg === '--supabase-port') { if (!canonicalSupabasePort(argv[++i])) supabasePortBad = true; continue; }
    if (arg === '--bridge-dir') { const next = argv[++i]; if (typeof next !== 'string' || next.trim() === '' || next.startsWith('-')) return { error: 'bridge-dir' }; continue; }
    return { error: 'args' };
  }
  if (stop) return { stop: true };
  if (supabasePortBad) return { error: 'supabase-port' };
  if (invite !== undefined || inviteList) {
    if (bridge || fixture !== undefined || (invite !== undefined && inviteList)) return { error: 'args' };
    if (inviteList) return { inviteList: true };
    return { invite };
  }
  if (bridge && fixture !== undefined) return { error: 'args' };
  if (!/^\d+$/.test(port) || BLOCKED.has(port) || Number(port) > 65535) return { error: 'port' };
  return { port, fixture, bridge };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeTrialEmail(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  if (email.length < 1 || email.length > 100 || !EMAIL_RE.test(email)) return '';
  return email;
}

export function parseOwnerEmails(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const email = normalizeTrialEmail(part);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

export function maskEmail(email) {
  const at = email.indexOf('@');
  if (at < 1) return '';
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`;
}

function whitelistLines(emails) {
  return [`whitelist: ok ${emails.length}`, ...emails.map(maskEmail)];
}

export function parseEnvFile(text) {
  const map = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    map[key] = value;
  }
  return map;
}

export function slotsFrom(raw) {
  if (raw == null || String(raw).trim() === '') return 6;
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n >= 0 && n <= 32 ? n : 6;
}

/** Keep an existing token. Append a missing token and the default slot count. */
export function mergeBridgeEnv(text, token) {
  const map = parseEnvFile(text);
  const hadToken = typeof map.LLM_BRIDGE_TOKEN === 'string' && map.LLM_BRIDGE_TOKEN.trim() !== '';
  const nextToken = hadToken ? map.LLM_BRIDGE_TOKEN.trim() : token;
  const hadSlots = map.BRIDGE_DEV_SLOTS != null && String(map.BRIDGE_DEV_SLOTS).trim() !== '';
  let out = String(text ?? '');
  if (out.length > 0 && !out.endsWith('\n')) out += '\n';
  if (!hadToken) out += `LLM_BRIDGE_TOKEN=${nextToken}\n`;
  if (!hadSlots) out += 'BRIDGE_DEV_SLOTS=6\n';
  return { token: nextToken, slots: slotsFrom(map.BRIDGE_DEV_SLOTS), text: out, wrote: !hadToken || !hadSlots };
}

export function envFileAllowed(file) {
  const resolved = path.resolve(file);
  const upper = resolved.toUpperCase();
  if (!upper.startsWith('D:\\')) return false;
  if (process.env.VITEST === 'true') {
    return upper.startsWith(`${path.resolve(WEB, 'test-results').toUpperCase()}\\`);
  }
  return upper === path.resolve(WEB, '.env.local').toUpperCase();
}

export function ownedCommand(cmd) {
  const text = String(cmd ?? '').replaceAll('/', '\\').toLowerCase();
  if (!text || text.includes('grok.exe')) return false;
  return text.includes('\\tools\\bridge-worker\\worker.mjs')
    || text.includes('\\scripts\\local\\trial.mjs')
    || text.includes('\\next\\dist\\bin\\next');
}

export function stopTargets(record, commands) {
  const seen = new Set();
  const out = [];
  for (const pid of [record?.owner, record?.next, record?.worker]) {
    if (!Number.isInteger(pid) || pid <= 0 || DENY_PIDS.has(pid) || seen.has(pid)) continue;
    seen.add(pid);
    if (ownedCommand(commands?.[pid])) out.push(pid);
  }
  return out;
}

function providerGap(env, provider, baseRequired) {
  const keyName = KEY_FOR[provider];
  const baseName = BASE_FOR[provider];
  if (!keyName || !baseName) return { bad: true, missing: [] };
  const missing = [];
  if (blank(env[keyName])) missing.push(keyName);
  if (baseRequired && blank(env[baseName])) missing.push(baseName);
  return { missing };
}

export function modelDecision(env, fixture, bridge = false) {
  if (bridge) {
    if (fixture !== undefined) return fail('trial: fail\nargs: fail');
    if (env.LLM_MODE === 'mock' || env.LLM_PROVIDER === 'mock') return fail('trial: fail\nmodel: fail mock');
    return { code: 0, mode: 'bridge' };
  }
  if (fixture !== undefined) {
    if (fixture === '') return fail('trial: fail\nmissing: FIXTURE_URL');
    const got = classifyUrl(fixture);
    if (!got.ok) return fail(`trial: fail\nurl: fail ${got.reason}`);
    if (got.protocol !== 'http:') return fail('trial: fail\nurl: fail scheme');
    if (BLOCKED.has(got.port || '80')) return fail('trial: fail\nurl: fail port');
    return { code: 0, mode: 'fixture', upstream: fixture.trim().replace(/\/$/, '') };
  }
  if (env.LLM_MODE === 'mock' || env.LLM_PROVIDER === 'mock' || env.EMBEDDING_PROVIDER === 'mock') {
    return fail('trial: fail\nmodel: fail mock');
  }
  if (blank(env.LLM_PROVIDER)) return fail('trial: fail\nmissing: LLM_PROVIDER');
  const chat = providerGap(env, env.LLM_PROVIDER, true);
  if (chat.bad) return fail('trial: fail\nmodel: fail provider');
  const missing = [...chat.missing];
  const embed = env.EMBEDDING_PROVIDER;
  if (!blank(embed) && embed !== env.LLM_PROVIDER) {
    const extra = providerGap(env, embed, true);
    if (extra.bad) return fail('trial: fail\nmodel: fail provider');
    missing.push(...extra.missing);
  }
  if (missing.length > 0) return fail(`trial: fail\nmissing: ${[...new Set(missing)].join(', ')}`);
  const base = classifyUrl(env[BASE_FOR[env.LLM_PROVIDER]]);
  if (!base.ok) return fail(`trial: fail\nurl: fail ${base.reason}`);
  if (base.protocol !== 'http:') return fail('trial: fail\nurl: fail scheme');
  return { code: 0, mode: 'config', upstream: env[BASE_FOR[env.LLM_PROVIDER]].trim().replace(/\/$/, '') };
}

export function buildChildEnv(env, decision) {
  const child = {
    ...env,
    APP_ENV: 'dev',
    AUTH_USE_SUPABASE_OTP: 'true',
    PREP_REPO: 'supabase',
    PPT_REPO: 'supabase',
    NEXT_PUBLIC_API_MOCKING: '',
  };
  delete child.VERCEL_ENV;
  delete child.LLM_MODE;
  if (decision.mode === 'fixture') {
    child.LLM_PROVIDER = 'xai';
    child.EMBEDDING_PROVIDER = 'xai';
    child.XAI_BASE_URL = decision.upstream;
    if (blank(child.XAI_API_KEY)) child.XAI_API_KEY = 'local-fixture';
    delete child.OPENAI_BASE_URL;
    delete child.DEEPSEEK_BASE_URL;
    delete child.LLM_BRIDGE_URL;
  }
  if (decision.mode === 'bridge') {
    child.LLM_PROVIDER = 'bridge';
    child.EMBEDDING_PROVIDER = 'mock';
    child.LLM_BRIDGE_URL = decision.upstream;
    child.LLM_BRIDGE_TOKEN = decision.token;
    child.BRIDGE_DEV_SLOTS = String(decision.slots);
    for (const prefix of ['OPENAI', 'XAI', 'DEEPSEEK']) { delete child[`${prefix}_BASE_URL`]; delete child[`${prefix}_API_KEY`]; }
  }
  return child;
}

function redact(text, env) {
  let out = text;
  for (const name of SECRETS) {
    const value = env[name];
    if (typeof value === 'string' && value.length >= 8) out = out.split(value).join('[redacted]');
  }
  return out.split('local-fixture').join('[redacted]');
}

function loadBridgeFile(io) {
  const file = io.envPath ?? path.join(WEB, '.env.local');
  if (!envFileAllowed(file)) return fail('trial: fail\nenv: fail');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (error) {
    if (error?.code !== 'ENOENT') return fail('trial: fail\nenv: fail');
  }
  const existing = parseEnvFile(text).LLM_BRIDGE_TOKEN?.trim() ?? '';
  const token = existing || (io.randomToken ?? (() => randomBytes(32).toString('hex')))();
  if (typeof token !== 'string' || token.trim().length < 16 || /[\r\n\s]/.test(token)) return fail('trial: fail\nenv: fail');
  const merged = mergeBridgeEnv(text, token.trim());
  if (!merged.wrote) return merged;
  try { writeFileSync(file, merged.text, { encoding: 'utf8' }); } catch { return fail('trial: fail\nenv: fail'); }
  return merged;
}

async function probeAll(env, origin, fetchImpl, fixture, pause) {
  const wait = pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const jobs = [
    ['auth', `${origin}/auth/v1/health`, false],
    ['rest', `${origin}/rest/v1/`, true],
    ['storage', `${origin}/storage/v1/status`, true],
    ['mailpit', 'http://127.0.0.1:55324/api/v1/info', false],
  ];
  if (fixture) jobs.push(['fixture', fixture, false]);
  const lines = [];
  let ok = true;
  for (const [name, url, withKey] of jobs) {
    const headers = withKey ? probeHeaders(url, env) : {};
    let status = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { status = await fetchImpl(url, headers); } catch { status = 0; }
      if (status === 200 || attempt === 2) break;
      await wait(1000);
    }
    if (status !== 200) ok = false;
    lines.push(`${name}: ${status === 200 ? 'pass' : 'fail'}`);
  }
  return { ok, lines };
}

async function waitClaim(io, origin, token) {
  const tries = io.claimTries ?? 180;
  const pause = io.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const url = `${origin}/api/internal/bridge/claim`;
  const headers = { authorization: `Bearer ${token}`, 'x-bridge-worker': 'trial-health' };
  for (let i = 0; i < tries; i += 1) {
    let status = 0;
    try { status = await io.claim(url, headers); } catch { status = 0; }
    if (status === 204 || status === 200) return true;
    if (i < tries - 1) await pause(1000);
  }
  return false;
}

function localStatus(url, headers, method) {
  let parsed;
  try { parsed = new URL(url); } catch { return method === 'GET' ? Promise.reject(new Error('fetch')) : Promise.resolve(0); }
  const blocked = parsed.protocol !== 'http:' || !LOCAL.has(parsed.hostname) || parsed.port === '3100' || parsed.port === '3000' || parsed.port === '';
  if (blocked) return method === 'GET' ? Promise.reject(new Error('fetch')) : Promise.resolve(0);
  return new Promise((resolve) => {
    const req = http.request(url, { method, headers, timeout: 3000 }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
    req.end();
  });
}

function isLocalWhitelistUrl(raw, port = '55321') {
  let url;
  try { url = new URL(raw); } catch { return false; }
  return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port === port && url.pathname === '/rest/v1/invite_whitelist';
}

function serviceHeaders(env, extra) {
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY ?? '');
  return { apikey: key, authorization: `Bearer ${key}`, accept: 'application/json', ...extra };
}

function realRest(url, init, port = '55321') {
  if (!isLocalWhitelistUrl(url, port)) return Promise.resolve({ status: 0, text: '' });
  return new Promise((resolve) => {
    const req = http.request(url, { method: init.method, headers: init.headers, timeout: 5000 }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 262144) chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: size <= 262144 ? Buffer.concat(chunks).toString('utf8') : '' }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, text: '' }); });
    req.on('error', () => resolve({ status: 0, text: '' }));
    if (init.body) req.write(init.body);
    req.end();
  });
}

async function callWhitelist(fetchImpl, url, init, port = '55321') {
  if (!isLocalWhitelistUrl(url, port)) return { status: 0, text: '' };
  try {
    const result = await fetchImpl(url, init.headers, init);
    if (typeof result === 'number') return { status: result, text: '' };
    if (result && typeof result.status === 'number') return { status: result.status, text: String(result.text ?? '') };
  } catch { /* keep the failure text free of URL and key */ }
  return { status: 0, text: '' };
}

/** Insert missing rows only. An existing email is left as it is, including its note. */
async function writeWhitelist(env, origin, emails, note, fetchImpl, port = '55321') {
  if (emails.length === 0) return { ok: true };
  const listed = await callWhitelist(fetchImpl, `${origin}/rest/v1/invite_whitelist?select=email`, {
    method: 'GET', headers: serviceHeaders(env),
  }, port);
  if (listed.status !== 200) return { ok: false };
  let rows;
  try { rows = JSON.parse(listed.text || '[]'); } catch { return { ok: false }; }
  if (!Array.isArray(rows)) return { ok: false };
  const have = new Set(rows.flatMap((row) => (row && typeof row.email === 'string' ? [row.email] : [])));
  const missing = emails.filter((email) => !have.has(email));
  if (missing.length === 0) return { ok: true };
  const inserted = await callWhitelist(fetchImpl, `${origin}/rest/v1/invite_whitelist?on_conflict=email`, {
    method: 'POST',
    headers: serviceHeaders(env, { 'content-type': 'application/json', prefer: 'resolution=ignore-duplicates,return=minimal' }),
    body: JSON.stringify(missing.map((email) => ({ email, note }))),
  }, port);
  return { ok: inserted.status === 200 || inserted.status === 201 || inserted.status === 204 || inserted.status === 409 };
}

function ownersFrom(io) {
  if (typeof io?.envPath !== 'string' || io.envPath === '') return { code: 0, emails: [] };
  if (!envFileAllowed(io.envPath)) return fail('trial: fail\nenv: fail');
  let text = '';
  try { text = readFileSync(io.envPath, 'utf8'); } catch (error) {
    if (error?.code !== 'ENOENT') return fail('trial: fail\nenv: fail');
  }
  return { code: 0, emails: parseOwnerEmails(parseEnvFile(text).TRIAL_OWNER_EMAILS) };
}

function gateLocal(env, port = '55321') {
  const missing = REQUIRED.filter((name) => blank(env[name]));
  if (missing.length > 0) return fail(`trial: fail\nmissing: ${missing.join(', ')}`);
  const supabase = classifySupabaseUrl(env.SUPABASE_URL, port);
  if (!supabase.ok) return fail(`trial: fail\nurl: fail ${supabase.reason}`);
  const db = classifyDbUrl(env.SUPABASE_DB_URL, port);
  if (!db.ok) return fail(`trial: fail\nurl: fail ${db.reason}`);
  if (env.VERCEL_ENV === 'production' || env.APP_ENV === 'production' || env.APP_ENV === 'prod') {
    return fail('trial: fail\nurl: fail production');
  }
  return { code: 0, origin: supabase.origin };
}

async function inviteCommand(env, origin, raw, fetchImpl, port = '55321') {
  const email = normalizeTrialEmail(raw);
  if (!email) return fail('trial: fail\ninvite: fail');
  const wrote = await writeWhitelist(env, origin, [email], 'trial-invite', fetchImpl, port);
  if (!wrote.ok) return fail('trial: fail\nwhitelist: fail');
  return done(0, ['trial: pass', ...whitelistLines([email])].join('\n'));
}

async function listCommand(env, origin, fetchImpl, port = '55321') {
  const result = await callWhitelist(fetchImpl, `${origin}/rest/v1/invite_whitelist?select=email&order=email.asc`, {
    method: 'GET', headers: serviceHeaders(env),
  }, port);
  if (result.status !== 200) return fail('trial: fail\nwhitelist: fail');
  let rows;
  try { rows = JSON.parse(result.text || '[]'); } catch { return fail('trial: fail\nwhitelist: fail'); }
  if (!Array.isArray(rows)) return fail('trial: fail\nwhitelist: fail');
  const emails = [];
  for (const row of rows) {
    const email = normalizeTrialEmail(row?.email);
    if (!email) return fail('trial: fail\nwhitelist: fail');
    emails.push(email);
  }
  return done(0, ['trial: pass', ...whitelistLines(emails)].join('\n'));
}

export function realFetch(url, headers = {}, init, port = '55321') {
  if (init && typeof init.method === 'string') return realRest(url, init, port);
  return localStatus(url, headers, 'GET');
}

export function realClaim(url, headers = {}) {
  return localStatus(url, headers, 'POST');
}

export function realPortBusy(port) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.connect({ host: '127.0.0.1', port: Number(port) });
    const finish = (busy) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(busy);
    };
    const timer = setTimeout(() => finish(false), 400);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function runStop(io) {
  const record = await io.readPid();
  if (!record) return fail('trial: fail\nstop: none');
  const commands = await io.commands(record);
  const targets = stopTargets(record, commands);
  for (const pid of targets) {
    try { io.kill(pid); } catch { /* already gone */ }
  }
  io.clearPid?.();
  return done(0, `trial: stop\nstopped: ${targets.join(',')}\n`);
}

export async function runTrial(env, argv, io) {
  const args = parseArgs(argv);
  if (args.help) return done(0, 'usage: node ../scripts/local/trial.mjs --port 3001 [--supabase-port <n>] [--fixture <local-url> | --bridge | --stop | --invite <email> | --invite-list]');
  if (args.stop) return runStop(io);
  const bridge = resolveBridgeDir(argv, env);
  if (bridge.error) return fail('trial: fail\nbridge-dir: fail');
  const supabasePort = resolveSupabasePort(argv, env);
  if (supabasePort.error) return fail('trial: fail\nsupabase-port: fail');
  if (args.error) return fail(`trial: fail\n${args.error}: fail`);
  const gate = gateLocal(env, supabasePort.port);
  if (gate.code) return gate;
  const redactResult = (result) => ({ code: result.code, text: redact(result.text, env) });
  if (args.inviteList) return redactResult(await listCommand(env, gate.origin, io.fetch, supabasePort.port));
  if (args.invite !== undefined) return redactResult(await inviteCommand(env, gate.origin, args.invite, io.fetch, supabasePort.port));
  const owners = ownersFrom(io);
  if (owners.code) return redactResult(owners);
  const wrote = await writeWhitelist(env, gate.origin, owners.emails, 'trial-owner', io.fetch, supabasePort.port);
  if (!wrote.ok) return fail('trial: fail\nwhitelist: fail');
  const model = modelDecision(env, args.fixture, args.bridge === true);
  if (model.code !== 0) return { code: 1, text: redact(model.text, env) };
  for (const name of ['APP_URL', 'XAI_BASE_URL', 'OPENAI_BASE_URL', 'DEEPSEEK_BASE_URL', 'LLM_BRIDGE_URL']) {
    if (model.mode === 'fixture' && name !== 'APP_URL') continue;
    if (model.mode === 'bridge' && name !== 'APP_URL' && name !== 'LLM_BRIDGE_URL') continue;
    if (blank(env[name])) continue;
    const got = classifyUrl(env[name]);
    if (!got.ok) return fail(`trial: fail\nurl: fail ${got.reason}`);
  }
  if (await io.portBusy(Number(args.port))) return fail('trial: fail\nport: busy');
  const probed = await probeAll(env, gate.origin, io.fetch, model.mode === 'fixture' ? model.upstream : '', io.pause);
  if (!probed.ok) return { code: 1, text: redact(`trial: fail\n${probed.lines.join('\n')}\n`, env) };
  let decision = model;
  if (model.mode === 'bridge') {
    const loaded = loadBridgeFile(io);
    if (loaded.code) return { code: 1, text: redact(loaded.text, env) };
    decision = { ...model, upstream: `http://127.0.0.1:${args.port}`, token: loaded.token, slots: loaded.slots };
  }
  const child = buildChildEnv(env, decision);
  if (child.NEXT_PUBLIC_API_MOCKING === 'enabled') return fail('trial: fail\nmsw: on');
  const proc = io.spawn({ port: args.port, env: child });
  let worker;
  if (decision.mode === 'bridge') {
    if (typeof io.spawnWorker !== 'function' || typeof io.claim !== 'function') {
      proc.kill();
      return fail('trial: fail\nstart: fail');
    }
    const spec = {
      args: [WORKER],
      env: { ...child, BRIDGE_WT_DIR: bridge.dir },
      windowsHide: true,
      shell: false,
    };
    worker = io.spawnWorker(spec);
    const healthy = await waitClaim(io, decision.upstream, decision.token);
    if (!healthy) {
      worker.kill();
      proc.kill();
      return { code: 1, text: redact('trial: fail\nbridge: fail\n', { ...env, LLM_BRIDGE_TOKEN: decision.token }) };
    }
    io.writePid?.({ owner: process.pid, next: proc.pid, worker: worker.pid });
  }
  const supabaseArg = supabasePort.port === '55321' ? '' : ` --supabase-port ${supabasePort.port}`;
  const command = `node ../scripts/local/trial.mjs --port ${args.port}${supabaseArg}${
    decision.mode === 'fixture' ? ` --fixture ${decision.upstream}` : decision.mode === 'bridge' ? ' --bridge' : ''
  }`;
  const lines = [
    'trial: pass', `supabase: 127.0.0.1:${supabasePort.port}`, ...whitelistLines(owners.emails), ...probed.lines, 'msw: off', 'otp: supabase',
    'prep_repo: supabase', 'ppt_repo: supabase', 'app_env: dev', `port: ${args.port}`,
    `url: http://127.0.0.1:${args.port}/login`,
    decision.mode === 'fixture' ? 'model: fixture' : decision.mode === 'bridge' ? 'model: bridge' : 'model: local',
    ...(decision.mode === 'fixture' ? ['label: 合成结果，只验证接线'] : []),
    ...(decision.mode === 'bridge' ? ['embedding: mock', `slots: ${decision.slots}`, `worker: ${worker.pid}`] : []),
    `pid: ${proc.pid}`, `command: ${command}`,
  ];
  return {
    code: 0,
    text: redact(`${lines.join('\n')}\n`, decision.token ? { ...env, LLM_BRIDGE_TOKEN: decision.token } : env),
    env: child,
    pid: proc.pid,
  };
}

const stops = [];
function trackChild(child) {
  const stop = () => { if (child.exitCode === null && child.pid) child.kill(); };
  if (stops.push(stop) === 1) {
    const stopAll = () => { for (const fn of stops) fn(); };
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopAll(); process.exit(0); });
  }
  return { pid: child.pid ?? 0, kill: stop };
}

function realSpawn(spec) {
  const nextBin = path.join(WEB, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn(process.execPath, [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', String(spec.port)], {
    cwd: WEB, env: spec.env, stdio: 'inherit', windowsHide: true,
  });
  child.on('exit', (code) => { for (const fn of stops) fn(); process.exit(code ?? 0); });
  return trackChild(child);
}

function realSpawnWorker(spec) {
  return trackChild(spawn(process.execPath, spec.args, {
    cwd: path.dirname(spec.args[0]), env: spec.env, stdio: 'ignore', windowsHide: true, shell: false,
  }));
}

function commandOf(pid) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { windowsHide: true, timeout: 8000 }, (err, stdout) => resolve(err ? '' : String(stdout ?? '')));
  });
}

function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

if (ranAsCli()) {
  const argv = process.argv.slice(2);
  const bridge = resolveBridgeDir(argv, process.env);
  if (bridge.error) { process.stdout.write('trial: fail\nbridge-dir: fail\n'); process.exit(1); }
  const store = pidStore(bridge.dir);
  const parsed = parseArgs(argv);
  const supabaseForCli = resolveSupabasePort(argv, process.env);
  if (!parsed.stop && !parsed.help && supabaseForCli.error) { process.stdout.write('trial: fail\nsupabase-port: fail\n'); process.exit(1); }
  const fetchPort = supabaseForCli.port ?? '55321';
  const opening = parsed.stop
    ? runStop({
      readPid: store.readPid,
      clearPid: store.clearPid,
      kill: (pid) => process.kill(pid),
      commands: async (record) => Object.fromEntries(await Promise.all(
        [record?.owner, record?.next, record?.worker].filter((pid) => Number.isInteger(pid) && pid > 0).map(async (pid) => [pid, await commandOf(pid)]),
      )),
    })
    : runTrial(process.env, argv, {
      fetch: (url, headers, init) => realFetch(url, headers, init, fetchPort),
      portBusy: realPortBusy, spawn: realSpawn, spawnWorker: realSpawnWorker, claim: realClaim,
      envPath: path.join(WEB, '.env.local'), writePid: store.writePid,
    });
  opening.then((result) => { process.stdout.write(result.text); if (result.code !== 0) process.exit(result.code); })
    .catch(() => { process.stdout.write('trial: fail\nstart: fail\n'); process.exit(1); });
}
