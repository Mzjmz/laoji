/**
 * 巡检 SQL。没有本机 URL 时 gate() 跳过，不连接远程库。
 * 只读：不写邮箱、简历、JD、密钥或正文。
 * Docker 上的 inspect.sql 用 pg_stat_user_tables 的插入、更新、删除计数核对没有写入。
 * 本机 Supabase 与别的 db 用例共用，这里只发 count / select，不比较全表行数。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { gate, serviceClient } from './local';

const opened = gate();
const SQL_PATH = path.resolve(__dirname, '../../../scripts/ops/inspect.sql');

function sqlText(): string {
  return readFileSync(SQL_PATH, 'utf8').replace(/^\uFEFF/, '');
}

function statements(sql: string): string[] {
  const stripped = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '\n');
  return stripped
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

describe('inspect.sql stays read-only', () => {
  it('opens with default_transaction_read_only and only selects', () => {
    const sql = sqlText();
    const first = sql.split(/\r?\n/, 1)[0] ?? '';
    expect(first).toBe('set default_transaction_read_only = on;');
    const parts = statements(sql);
    expect(parts[0]?.toLowerCase()).toBe('set default_transaction_read_only = on');
    const rest = parts.slice(1);
    expect(rest.length).toBeGreaterThan(0);
    for (const part of rest) expect(part).toMatch(/^(select|with)\b/i);
    const body = rest.join('\n');
    expect(body).toMatch(/quota_anomaly_count/);
    expect(body).toMatch(/expired_reservation_count/);
    expect(body).toMatch(/failed_count/);
    expect(body).toMatch(/pending_original_count/);
    expect(body).not.toMatch(
      /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|merge|call|into)\b/i,
    );
  });
});

type Cmd = { status: number; stdout: string; stderr: string };

function docker(args: string[], input?: string): Cmd {
  const run = spawnSync('docker', args, { input, encoding: 'utf8', windowsHide: true });
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

function psqlText(cid: string, database: string, sql: string): string {
  const run = docker([
    'exec',
    cid,
    'psql',
    '-U',
    'postgres',
    '-d',
    database,
    '-v',
    'ON_ERROR_STOP=1',
    '-tAc',
    sql,
  ]);
  expect(run.status, run.stderr.slice(0, 400)).toBe(0);
  return run.stdout.replaceAll('\r', '').trim();
}

function localInspectDb(): { cid: string; database: string } {
  const listed = docker(['ps', '-q', '--filter', 'ancestor=pgvector/pgvector:pg15']);
  expect(listed.status, listed.stderr.slice(0, 200)).toBe(0);
  const hits: string[] = [];
  for (const id of listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)) {
    const ports = docker(['inspect', '-f', '{{json .NetworkSettings.Ports}}', id]);
    expect(ports.status).toBe(0);
    if (
      ports.stdout.includes('"HostIp":"127.0.0.1"') &&
      ports.stdout.includes('"HostPort":"54329"')
    ) {
      hits.push(id);
    }
  }
  expect(hits).toHaveLength(1);
  const cid = hits[0] ?? '';
  const names = psqlText(
    cid,
    'postgres',
    "select datname from pg_database where datistemplate = false order by case when datname = 'be1test' then 0 else 1 end, datname",
  );
  for (const name of names
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)) {
    expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    const has = psqlText(
      cid,
      name,
      "select case when to_regclass('public.upload_file') is null then 'no' else 'yes' end",
    );
    if (has === 'yes') return { cid, database: name };
  }
  throw new Error('no local database has public.upload_file');
}

function tupleChange(cid: string, database: string): string {
  return psqlText(
    cid,
    database,
    "select coalesce(sum(n_tup_ins),0)::text || ',' || coalesce(sum(n_tup_upd),0)::text || ',' || coalesce(sum(n_tup_del),0)::text from pg_stat_user_tables",
  );
}

async function countOf(
  admin: SupabaseClient,
  table: string,
  column: string,
  filter?: (query: Filter) => Filter,
): Promise<number> {
  let query = admin.from(table).select(column, { count: 'exact', head: true });
  if (filter) query = filter(query as unknown as Filter) as unknown as typeof query;
  const read = await query;
  if (read.error) throw new Error(`${table} ${read.error.code ?? 'failed'}`);
  if (typeof read.count !== 'number') throw new Error(`${table} count`);
  return read.count;
}

type Filter = {
  eq(column: string, value: string): Filter;
  in(column: string, values: string[]): Filter;
  is(column: string, value: null): Filter;
  lt(column: string, value: string): Filter;
  lte(column: string, value: string): Filter;
  gt(column: string, value: number): Filter;
  gte(column: string, value: number): Filter;
  not(column: string, op: string, value: null): Filter;
};

describe('local inspect counts', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db = opened.db;

  beforeAll(() => {
    server.close();
  });

  it('runs inspect.sql on the local docker database without writing', () => {
    const target = localInspectDb();
    const before = tupleChange(target.cid, target.database);
    const ran = docker(
      [
        'exec',
        '-i',
        target.cid,
        'psql',
        '-U',
        'postgres',
        '-d',
        target.database,
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        '-',
      ],
      sqlText(),
    );
    expect(ran.status, `${ran.stderr}\n${ran.stdout}`.slice(0, 800)).toBe(0);
    expect(ran.stdout).toMatch(/quota_anomaly_count/);
    expect(ran.stdout).toMatch(/expired_reservation_count/);
    expect(ran.stdout).toMatch(/failed_count/);
    expect(ran.stdout).toMatch(/pending_original_count/);
    const lines = ran.stdout.split(/\r?\n/).map((line) => line.trim());
    expect(lines).toContain('on');
    expect(tupleChange(target.cid, target.database)).toBe(before);
  });

  it('reads quota, failed tasks, and pending originals on the local supabase without writing', async () => {
    const admin = serviceClient(db);
    const usage = await admin.from('quota_usage').select('used,reserved,key,user_id');
    const limits = await admin.from('quota_config').select('key,default_value,user_id');
    expect(usage.error, usage.error?.code ?? '').toBeNull();
    expect(limits.error, limits.error?.code ?? '').toBeNull();

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const now = new Date().toISOString();
    const reads = await Promise.all([
      countOf(admin, 'quota_reservation', 'id', (q) =>
        q.eq('status', 'reserved').lt('expires_at', now),
      ),
      countOf(admin, 'ai_task', 'id', (q) => q.eq('status', 'failed')),
      countOf(admin, 'ppt_project', 'id', (q) => q.eq('status', 'failed')),
      countOf(admin, 'export_job', 'id', (q) => q.eq('status', 'failed')),
      countOf(admin, 'bridge_job', 'id', (q) => q.eq('status', 'failed')),
      countOf(admin, 'job_card', 'id', (q) => q.eq('analyze_status', 'failed')),
      countOf(admin, 'job_card', 'id', (q) => q.eq('questions_status', 'failed')),
      countOf(admin, 'upload_file', 'id', (q) =>
        q.is('file_deleted_at', null).eq('purpose', 'resume').in('redact_status', ['ok', 'failed']),
      ),
      countOf(admin, 'upload_file', 'id', (q) =>
        q
          .is('file_deleted_at', null)
          .in('parse_status', ['failed', 'scanned_pdf'])
          .lte('created_at', cutoff),
      ),
      countOf(admin, 'upload_file', 'id', (q) =>
        q.is('file_deleted_at', null).not('resume_deleted_at', 'is', null),
      ),
      countOf(admin, 'upload_file', 'id', (q) =>
        q.is('file_deleted_at', null).gte('delete_attempts', 3),
      ),
      countOf(admin, 'upload_file', 'id', (q) =>
        q.is('file_deleted_at', null).gt('delete_attempts', 0),
      ),
    ]);
    for (const value of reads) expect(value).toBeGreaterThanOrEqual(0);
  });
});
