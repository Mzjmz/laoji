#!/usr/bin/env node
/** Local trial. Process env only. Never prints secrets or kills another process. */
import { spawn } from 'node:child_process';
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

export function classifySupabaseUrl(raw) {
  const got = classifyUrl(raw);
  if (!got.ok) return got;
  if (got.protocol !== 'http:') return { ok: false, reason: 'scheme' };
  if ((got.pathname !== '/' && got.pathname !== '') || got.search || got.hash) return { ok: false, reason: 'path' };
  if ((got.port || '80') !== '55321') return { ok: false, reason: 'port' };
  return { ok: true, origin: got.origin };
}

export function classifyDbUrl(raw) {
  if (blank(raw)) return { ok: true };
  if (/production|\/\/prod[.-]/i.test(raw)) return { ok: false, reason: 'production' };
  if (/staging|supabase\.co|vercel\.app/i.test(raw)) return { ok: false, reason: /staging/i.test(raw) ? 'staging' : 'cloud' };
  const match = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(raw.trim());
  if (!match) return { ok: false, reason: 'parse' };
  const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
  if (!LOCAL.has(host)) return { ok: false, reason: 'cloud' };
  if ((match[2] || '5432') !== '55322') return { ok: false, reason: 'port' };
  return { ok: true };
}

export function parseArgs(argv) {
  let port = '3001';
  let fixture;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--port') { port = argv[(i += 1)] ?? ''; continue; }
    if (arg === '--fixture') { fixture = argv[(i += 1)] ?? ''; continue; }
    return { error: 'args' };
  }
  if (!/^\d+$/.test(port) || BLOCKED.has(port) || Number(port) > 65535) return { error: 'port' };
  return { port, fixture };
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

export function modelDecision(env, fixture) {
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

async function probeAll(env, origin, fetchImpl, fixture) {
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
    let status = 0;
    try { status = await fetchImpl(url, withKey ? probeHeaders(url, env) : {}); } catch { status = 0; }
    if (status !== 200) ok = false;
    lines.push(`${name}: ${status === 200 ? 'pass' : 'fail'}`);
  }
  return { ok, lines };
}

export function realFetch(url, headers = {}) {
  let parsed;
  try { parsed = new URL(url); } catch { return Promise.reject(new Error('fetch')); }
  if (parsed.protocol !== 'http:' || !LOCAL.has(parsed.hostname) || parsed.port === '3100' || parsed.port === '3000' || parsed.port === '') {
    return Promise.reject(new Error('fetch'));
  }
  return new Promise((resolve) => {
    const req = http.get(url, { headers, timeout: 3000 }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
  });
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

export async function runTrial(env, argv, io) {
  const args = parseArgs(argv);
  if (args.help) return done(0, 'usage: node ../scripts/local/trial.mjs --port 3001 [--fixture <local-url>]');
  if (args.error) return fail(`trial: fail\n${args.error}: fail`);
  const missing = REQUIRED.filter((name) => blank(env[name]));
  if (missing.length > 0) return fail(`trial: fail\nmissing: ${missing.join(', ')}`);
  const supabase = classifySupabaseUrl(env.SUPABASE_URL);
  if (!supabase.ok) return fail(`trial: fail\nurl: fail ${supabase.reason}`);
  const db = classifyDbUrl(env.SUPABASE_DB_URL);
  if (!db.ok) return fail(`trial: fail\nurl: fail ${db.reason}`);
  if (env.VERCEL_ENV === 'production' || env.APP_ENV === 'production' || env.APP_ENV === 'prod') {
    return fail('trial: fail\nurl: fail production');
  }
  const model = modelDecision(env, args.fixture);
  if (model.code !== 0) return { code: 1, text: redact(model.text, env) };
  for (const name of ['APP_URL', 'XAI_BASE_URL', 'OPENAI_BASE_URL', 'DEEPSEEK_BASE_URL', 'LLM_BRIDGE_URL']) {
    if (model.mode === 'fixture' && name !== 'APP_URL') continue;
    if (blank(env[name])) continue;
    const got = classifyUrl(env[name]);
    if (!got.ok) return fail(`trial: fail\nurl: fail ${got.reason}`);
  }
  if (await io.portBusy(Number(args.port))) return fail('trial: fail\nport: busy');
  const probed = await probeAll(env, supabase.origin, io.fetch, model.mode === 'fixture' ? model.upstream : '');
  if (!probed.ok) return { code: 1, text: redact(`trial: fail\n${probed.lines.join('\n')}\n`, env) };
  const child = buildChildEnv(env, model);
  if (child.NEXT_PUBLIC_API_MOCKING === 'enabled') return fail('trial: fail\nmsw: on');
  const proc = io.spawn({ port: args.port, env: child });
  const command = `node ../scripts/local/trial.mjs --port ${args.port}${model.mode === 'fixture' ? ` --fixture ${model.upstream}` : ''}`;
  const lines = [
    'trial: pass', 'supabase: 127.0.0.1:55321', ...probed.lines, 'msw: off', 'otp: supabase',
    'prep_repo: supabase', 'ppt_repo: supabase', 'app_env: dev', `port: ${args.port}`,
    `url: http://127.0.0.1:${args.port}/login`, model.mode === 'fixture' ? 'model: fixture' : 'model: local',
    ...(model.mode === 'fixture' ? ['label: 合成结果，只验证接线'] : []), `pid: ${proc.pid}`, `command: ${command}`,
  ];
  return { code: 0, text: redact(`${lines.join('\n')}\n`, env), env: child, pid: proc.pid };
}

function realSpawn(spec) {
  const nextBin = path.join(WEB, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn(process.execPath, [nextBin, 'dev', '--hostname', '127.0.0.1', '--port', String(spec.port)], {
    cwd: WEB, env: spec.env, stdio: 'inherit', windowsHide: true,
  });
  const stop = () => { if (child.exitCode === null && child.pid) child.kill(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  child.on('exit', (code) => process.exit(code ?? 0));
  return { pid: child.pid ?? 0, kill: stop };
}

function ranAsCli() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

if (ranAsCli()) {
  runTrial(process.env, process.argv.slice(2), { fetch: realFetch, portBusy: realPortBusy, spawn: realSpawn })
    .then((result) => { process.stdout.write(result.text); if (result.code !== 0) process.exit(result.code); })
    .catch(() => { process.stdout.write('trial: fail\nstart: fail\n'); process.exit(1); });
}
