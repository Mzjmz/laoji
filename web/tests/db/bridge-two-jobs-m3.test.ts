import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/**
 * PR-2 M3 双单回归。只在 gate-isodb 隔离栈（561xx）上跑：
 * 真 next dev（LLM_PROVIDER=bridge）+ 单独 spawn 的真 worker 进程（假 Grok Build，不调模型）。
 * 第一单 complete 经测试代理一直 503，worker 退避到 give_up；第二单是 chat，仍被领取，回答入库，再 GET 一次还在。
 * 护栏：LLM_BRIDGE_URL 显式指向本测试的代理，3001/3002/5532x 拒绝；只结束本测试 spawn 的 PID 并断言已退出；
 * 只数本用例的 job_id 和 user_id。worker 日志写到 BRIDGE_M3_DIR（默认 laoji\tmp）下自己的目录。
 */
const execFileAsync = promisify(execFile);
const WEB = path.resolve(__dirname, '../..');
const NEXT_BIN = path.join(WEB, 'node_modules/next/dist/bin/next');
const WORKER = path.resolve(WEB, '../tools/bridge-worker/worker.mjs');
const MOCK_BUILD = path.join(__dirname, 'fixtures/bridge-mock-build.mjs');
const M3_ROOT = process.env.BRIDGE_M3_DIR || 'D:\\codeSpace\\BigModel\\laoji\\tmp';
const ANSWER = 'm3-mock-answer';
const BANNED_BRIDGE_PORT = /^(3001|3002|5532\d)$/;
const opened = gate();

function assertBridgeUrl(raw: string | undefined): string {
  if (!raw) throw new Error('refuse bridge url');
  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' || !url.port || BANNED_BRIDGE_PORT.test(url.port)) {
    throw new Error('refuse bridge url');
  }
  return raw;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function keepTail(child: ChildProcess): () => string {
  const chunks: string[] = [];
  const take = (buf: Buffer) => {
    chunks.push(buf.toString('utf8'));
    while (chunks.join('').length > 4000 && chunks.length > 1) chunks.shift();
  };
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  return () => chunks.join('');
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 3) out = out.split(secret).join('[redacted]');
  return out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]');
}

function startNext(port: number, db: LocalDb, token: string): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERCEL_ENV;
  delete env.LLM_BRIDGE_URL;
  Object.assign(env, {
    APP_ENV: 'dev',
    LLM_PROVIDER: 'bridge',
    EMBEDDING_PROVIDER: 'mock',
    SUPABASE_URL: db.url,
    SUPABASE_ANON_KEY: db.anon,
    SUPABASE_SERVICE_ROLE_KEY: db.service,
    LLM_BRIDGE_TOKEN: token,
    NEXT_TELEMETRY_DISABLED: '1',
    PORT: String(port),
  });
  return spawn(process.execPath, [NEXT_BIN, 'dev', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: WEB,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    detached: false,
  });
}

async function waitClaim(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`next exited ${child.exitCode}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/internal/bridge/claim`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 401) return;
    } catch {
      // next 还在编译
    }
    await pause(400);
  }
  throw new Error('bridge claim not ready');
}

/** 只结束本测试 spawn 的 next 及其子孙 node（按父 PID 追），跳过老板定的禁止 PID。 */
async function stopNext(child: ChildProcess | null): Promise<void> {
  const pid = child?.pid;
  if (!pid || pid === 30012 || pid === 32668) return;
  const command = [
    `$ids = New-Object System.Collections.Generic.List[int]; [void]$ids.Add(${pid})`,
    '$all = @(Get-CimInstance Win32_Process); $grow = $true',
    'while ($grow) { $grow = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) { [void]$ids.Add([int]$p.ProcessId); $grow = $true } } }',
    'foreach ($id in @($ids)) { if (@(30012, 32668) -contains $id) { continue }; $p = $all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1; if ($p -and $p.Name -eq "node.exe") { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }',
  ].join('\n');
  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
    });
  } catch {
    if (!child?.killed) child?.kill();
  }
}

function startWorker(url: string, token: string, id: string, dir: string): ChildProcess {
  const env: Record<string, string> = {};
  for (const key of ['SystemRoot', 'PATH', 'Path', 'TEMP', 'TMP']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  Object.assign(env, {
    LLM_BRIDGE_URL: assertBridgeUrl(url),
    LLM_BRIDGE_TOKEN: token,
    BRIDGE_WORKER_ID: id,
    BRIDGE_WT_DIR: dir,
    BRIDGE_DEV_SLOTS: '6',
    GROK_BUILD_BIN: process.execPath,
    GROK_BUILD_ARGS: JSON.stringify([MOCK_BUILD, '{cwd}']),
  });
  return spawn(process.execPath, [WORKER], {
    cwd: dir,
    env: env as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    detached: false,
  });
}

/** 只结束自己 spawn 的 worker PID，并等它确实退出。 */
async function stopWorker(child: ChildProcess | null): Promise<number | null> {
  const pid = child?.pid;
  if (!child || !pid) return null;
  if (child.exitCode === null) child.kill();
  for (let i = 0; i < 50 && alive(pid); i += 1) await pause(200);
  return pid;
}

type Proxy = { port: number; blocked: () => number; server: Server };

/** worker 与 next 之间的代理。只有第一单的 complete 回 503，其余原样转发。 */
function startProxy(target: number, blockId: string): Promise<Proxy> {
  let blocked = 0;
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method === 'POST' && req.url === `/api/internal/bridge/jobs/${blockId}/complete`) {
      blocked += 1;
      res.writeHead(503).end();
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && !['host', 'connection', 'content-length'].includes(key)) {
        headers.set(key, value);
      }
    }
    try {
      const up = await fetch(`http://127.0.0.1:${target}${req.url}`, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const body = Buffer.from(await up.arrayBuffer());
      res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'text/plain' });
      res.end(body);
    } catch {
      res.writeHead(502).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ port, blocked: () => blocked, server });
    });
  });
}

async function call(url: string, method: string, token: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(240_000),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  return { status: res.status, text, body: parsed };
}

async function insertProfile(client: SupabaseClient, userId: string) {
  const session = await client.auth.getSession();
  const email = session.data.session?.user.email;
  const token = session.data.session?.access_token;
  if (!email || !token) throw new Error('session');
  const inserted = await client.from('profile').insert({
    id: userId,
    email,
    agreed_terms_version: '2026-10-v1',
    agreed_at: new Date().toISOString(),
  });
  if (inserted.error) throw new Error(`profile ${inserted.error.code}`);
  return token;
}

async function insertFirstJob(admin: SupabaseClient, runId: string): Promise<string> {
  const inserted = await admin
    .from('bridge_job')
    .insert({
      idempotency_key: `pr2-m3-${runId}-first`,
      kind: 'organize',
      status: 'queued',
      payload_redacted: { scene: 'organize', note: 'm3-first' },
      created_at: new Date(Date.now() - 60_000).toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    })
    .select('id')
    .single();
  if (inserted.error || !inserted.data) throw new Error(`insert ${inserted.error?.code}`);
  return (inserted.data as { id: string }).id;
}

describe('PR-2 M3 护栏', () => {
  it('LLM_BRIDGE_URL 缺省或指向 3001、3002、5532x 时拒绝启动', () => {
    expect(() => assertBridgeUrl(undefined)).toThrow('refuse bridge url');
    for (const port of [3001, 3002, 55321, 55322, 55323, 55324]) {
      expect(() => assertBridgeUrl(`http://127.0.0.1:${port}`)).toThrow('refuse bridge url');
    }
    expect(assertBridgeUrl('http://127.0.0.1:56123')).toBe('http://127.0.0.1:56123');
  });
});

describe('PR-2 M3 双单回归（真 worker）', () => {
  if (!opened.db) {
    it.skip(opened.skip ?? '跳过：没有隔离 Supabase', () => {});
    return;
  }
  const db: LocalDb = opened.db;

  it('第一单 complete 一直失败到 give_up，第二单 chat 仍被领取，回答入库且再读还在', async () => {
    const admin = serviceClient(db);
    const runId = crypto.randomUUID().slice(0, 8);
    const workerId = `pr2-m3-${runId}`;
    const dir = path.join(M3_ROOT, workerId);
    expect(dir.toLowerCase()).not.toContain('bridge-trial');
    mkdirSync(dir, { recursive: true });
    const token = crypto.randomUUID();
    const secrets = [token, db.anon, db.service];
    let next: ChildProcess | null = null;
    let worker: ChildProcess | null = null;
    let proxy: Proxy | null = null;
    let userId = '';
    const jobIds: string[] = [];
    let tail = () => '';
    let failed: unknown;
    try {
      const user = await signIn(db, admin, 'pr2m3');
      userId = user.id;
      const access = await insertProfile(user.client, user.id);
      const first = await insertFirstJob(admin, runId);
      jobIds.push(first);
      const port = await freePort();
      next = startNext(port, db, token);
      tail = keepTail(next);
      await waitClaim(port, next);
      proxy = await startProxy(port, first);
      const api = `http://127.0.0.1:${port}/api/v1`;
      const conv = await call(`${api}/conversations`, 'POST', access, { type: 'chat' });
      expect(conv.status).toBe(201);
      const convId = String(conv.body?.id);
      worker = startWorker(`http://127.0.0.1:${proxy.port}`, token, workerId, dir);
      const sent = await call(`${api}/conversations/${convId}/messages`, 'POST', access, {
        content: 'm3 问题',
      });
      expect(sent.status).toBe(200);
      expect(sent.text).toContain(ANSWER);

      const lines = readFileSync(path.join(dir, 'bridge-worker.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { job_id?: string; status: string });
      const of = (id: string) => lines.filter((l) => l.job_id === id).map((l) => l.status);
      expect(of(first)).toEqual([
        'claimed',
        'succeeded',
        '503',
        '503',
        '503',
        '503',
        '503',
        'give_up',
      ]);
      expect(proxy.blocked()).toBe(5);
      const chatId = lines.find((l) => l.job_id && l.job_id !== first)?.job_id ?? '';
      expect(chatId).not.toBe('');
      jobIds.push(chatId);
      expect(of(chatId)).toEqual(['claimed', 'succeeded']);

      const own = await admin
        .from('bridge_job')
        .select('id,kind,status,idempotency_key')
        .in('id', jobIds);
      if (own.error) throw new Error(`read ${own.error.code}`);
      const rows = new Map((own.data ?? []).map((r) => [r.id as string, r]));
      expect(rows.get(first)).toMatchObject({ kind: 'organize', status: 'running' });
      expect(rows.get(chatId)).toMatchObject({ kind: 'chat', status: 'succeeded' });

      for (let i = 0; i < 2; i += 1) {
        const got = await call(`${api}/conversations/${convId}`, 'GET', access);
        expect(got.status).toBe(200);
        const messages = (got.body?.messages ?? []) as {
          id: string;
          role: string;
          content: string;
          status: string;
        }[];
        expect(messages.map((m) => [m.role, m.status, m.content])).toEqual([
          ['user', 'ok', 'm3 问题'],
          ['assistant', 'ok', ANSWER],
        ]);
        expect(rows.get(chatId)?.idempotency_key).toBe(messages[0]?.id);
      }
      expect(lines.map((l) => JSON.stringify(l)).join('\n')).not.toContain(token);
    } catch (error) {
      const detail = redact(tail(), secrets).slice(-500);
      if (error instanceof Error && detail) error.message = `${error.message} | ${detail}`;
      failed = error;
    } finally {
      const pid = await stopWorker(worker);
      if (pid && alive(pid) && !failed) failed = new Error('worker pid still alive');
      await new Promise((resolve) => (proxy ? proxy.server.close(resolve) : resolve(null)));
      await stopNext(next);
      if (jobIds.length) await admin.from('bridge_job').delete().in('id', jobIds);
      if (userId) await admin.auth.admin.deleteUser(userId);
    }
    if (failed) throw failed;
    expect(worker?.pid && alive(worker.pid)).toBe(false);
  }, 420_000);
});
