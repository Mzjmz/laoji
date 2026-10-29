import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { formatLogLine, runWorker, type ClaimJob } from '../../../tools/bridge-worker/worker.mjs';
import { gate, serviceClient, type LocalDb } from './local';

const execFileAsync = promisify(execFile);
const WEB = path.resolve(__dirname, '../..');
const NEXT_BIN = path.join(WEB, 'node_modules/next/dist/bin/next');
const opened = gate();
const NOTE = 'clean-note';
const RESULT_NOTE = 'clean-result';
const BANNED_PIDS = new Set([30012, 32668]);

type OpenRow = {
  id: string;
  status: string;
  attempts: number;
  created_at: string;
  expires_at: string;
  claim_expires_at: string | null;
};

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 3) out = out.split(secret).join('[redacted]');
  }
  return out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]');
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string): Error {
  const message = error?.message ?? '';
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network/i.test(message)) {
    return new Error('db error connect');
  }
  return new Error(`db error ${error?.code ?? fallback}`);
}

async function retryConnect<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (!(error instanceof Error) || error.message !== 'db error connect' || i === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw last;
}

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
    let size = chunks.reduce((sum, part) => sum + part.length, 0);
    while (size > 4000 && chunks.length > 1) size -= chunks.shift()?.length ?? 0;
  };
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  return () => chunks.join('');
}

function startNext(port: number, db: LocalDb, token: string): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.APP_ENV = 'dev';
  delete env.VERCEL_ENV;
  delete env.LLM_BRIDGE_URL;
  env.SUPABASE_URL = db.url;
  env.SUPABASE_ANON_KEY = db.anon;
  env.SUPABASE_SERVICE_ROLE_KEY = db.service;
  env.LLM_BRIDGE_TOKEN = token;
  env.NEXT_TELEMETRY_DISABLED = '1';
  env.PORT = String(port);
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
  const url = `http://127.0.0.1:${port}/api/internal/bridge/claim`;
  const deadline = Date.now() + 150_000;
  let last = 'connect';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`next exited ${child.exitCode}`);
    try {
      const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(20_000) });
      const body = await res.text();
      if (res.status === 401) return;
      if (res.status === 404 && body.includes('NOT_FOUND')) {
        throw new Error('bridge claim returned 404');
      }
      last = String(res.status);
    } catch (error) {
      if (error instanceof Error && error.message === 'bridge claim returned 404') throw error;
      if (error instanceof Error && error.message.startsWith('next exited')) throw error;
      last = 'connect';
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`bridge claim not ready: ${last}`);
}

async function stopNext(child: ChildProcess | null): Promise<void> {
  const pid = child?.pid;
  if (!pid || BANNED_PIDS.has(pid)) return;
  const command = [
    `$root = ${pid}`,
    '$ban = @(30012, 32668)',
    '$all = @(Get-CimInstance Win32_Process)',
    '$ids = New-Object System.Collections.Generic.List[int]',
    '[void]$ids.Add($root)',
    '$grow = $true',
    'while ($grow) {',
    '  $grow = $false',
    '  foreach ($p in $all) {',
    '    $procId = [int]$p.ProcessId',
    '    $parentId = [int]$p.ParentProcessId',
    '    if ($ids.Contains($parentId) -and -not $ids.Contains($procId)) {',
    '      [void]$ids.Add($procId)',
    '      $grow = $true',
    '    }',
    '  }',
    '}',
    'foreach ($id in @($ids)) {',
    '  if ($ban -contains $id) { continue }',
    '  $proc = $all | Where-Object { [int]$_.ProcessId -eq $id } | Select-Object -First 1',
    '  if ($proc -and $proc.Name -eq "node.exe") { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }',
    '}',
  ].join('\n');
  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
    });
  } catch {
    if (!child?.killed) child?.kill();
  }
}

async function claimableHead(admin: SupabaseClient): Promise<string | null> {
  const now = Date.now();
  const res = await admin
    .from('bridge_job')
    .select('id,status,attempts,created_at,expires_at,claim_expires_at')
    .in('status', ['queued', 'running'])
    .lt('attempts', 3)
    .gt('expires_at', new Date(now).toISOString())
    .order('created_at', { ascending: true })
    .limit(40);
  if (res.error) throw dbFail(res.error, 'head');
  const rows = (res.data ?? []) as OpenRow[];
  const head = rows.find((row) => {
    if (row.status === 'queued') return true;
    const lease = row.claim_expires_at ? Date.parse(row.claim_expires_at) : 0;
    return lease < now;
  });
  return head?.id ?? null;
}

async function enqueue(admin: SupabaseClient): Promise<string> {
  const head = await claimableHead(admin);
  let created = new Date(Date.now() - 60_000).toISOString();
  if (head) {
    const current = await admin
      .from('bridge_job')
      .select('created_at')
      .eq('id', head)
      .maybeSingle();
    if (current.error) throw dbFail(current.error, 'created');
    const iso = (current.data as { created_at?: string } | null)?.created_at;
    if (iso) created = new Date(Date.parse(iso) - 1000).toISOString();
  }
  const inserted = await admin
    .from('bridge_job')
    .insert({
      idempotency_key: `b6-e2e-${crypto.randomUUID()}`,
      kind: 'organize',
      status: 'queued',
      payload_redacted: { scene: 'organize', note: NOTE },
      created_at: created,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    })
    .select('id')
    .single();
  if (inserted.error || !inserted.data) throw dbFail(inserted.error, 'insert');
  return (inserted.data as { id: string }).id;
}

describe('本地 bridge worker 联调', () => {
  if (!opened.db) {
    it.skip(opened.skip ?? '跳过：没有本地 Supabase', () => {});
    return;
  }
  const db: LocalDb = opened.db;

  it('入队后经本地 next 领取并完成，bridge_job 变为 succeeded', async () => {
    const admin = serviceClient(db);
    const token = crypto.randomUUID();
    const secrets = [token, db.anon, db.service];
    let child: ChildProcess | null = null;
    let id = '';
    let tail = () => '';
    let failed: unknown;
    try {
      id = await retryConnect(() => enqueue(admin));
      const port = await freePort();
      child = startNext(port, db, token);
      tail = keepTail(child);
      await waitClaim(port, child);
      const head = await claimableHead(admin);
      if (head !== id) throw new Error('bridge queue head is not the e2e row');
      const ac = new AbortController();
      const logs: string[] = [];
      let sawPayload = false;
      const outcome = await runWorker({
        env: {
          LLM_BRIDGE_URL: `http://127.0.0.1:${port}`,
          LLM_BRIDGE_TOKEN: token,
          BRIDGE_WORKER_ID: 'b6-e2e',
          BRIDGE_DEV_SLOTS: '6',
        },
        signal: ac.signal,
        slotsBusy: async () => 0,
        log: (entry) => logs.push(formatLogLine(entry)),
        sleep: async () => ac.abort(),
        fetch: async (url, init) => {
          const res = await fetch(url, init);
          if (String(url).includes('/complete')) ac.abort();
          return res;
        },
        runBuild: async (job: ClaimJob) => {
          if (job.id !== id) throw new Error('wrong_job');
          const payload = job.payload_redacted as { note?: string } | null;
          sawPayload = payload?.note === NOTE;
          return { note: RESULT_NOTE };
        },
      });
      expect(outcome.exit).toBe(0);
      expect(sawPayload).toBe(true);
      const text = logs.join('\n');
      expect(text).not.toContain(NOTE);
      expect(text).not.toContain(RESULT_NOTE);
      expect(text).not.toContain(token);
      expect(text).toContain('"status":"succeeded"');
      const row = await retryConnect(async () => {
        const read = await admin
          .from('bridge_job')
          .select('status,result,error')
          .eq('id', id)
          .single();
        if (read.error || !read.data) throw dbFail(read.error, 'read');
        return read.data as { status: string; result: unknown; error: string | null };
      });
      expect(['succeeded', 'failed']).toContain(row.status);
      expect(row.status).toBe('succeeded');
      expect(row.error).toBeNull();
      expect(row.result).toEqual({ note: RESULT_NOTE });
    } catch (error) {
      const detail = redact(tail(), secrets).slice(-500);
      if (error instanceof Error && detail) error.message = `${error.message} | ${detail}`;
      failed = error;
    } finally {
      await stopNext(child);
      if (id) {
        const removed = await admin.from('bridge_job').delete().eq('id', id);
        if (removed.error && !failed) failed = dbFail(removed.error, 'delete');
      }
    }
    if (failed) throw failed;
  }, 240_000);
});
