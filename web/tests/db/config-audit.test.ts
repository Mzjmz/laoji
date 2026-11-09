/** 真库：配置修改写入 config_audit_log。非本机或 API 不是 55321 则跳过。审计行保留。 */
import { spawnSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { gate, serviceClient, signIn, type LocalDb } from './local';

const opened = gate();

type AuditValue = {
  key?: string;
  value?: unknown;
  user_id?: string | null;
  default_value?: number;
};

type AuditRow = {
  id: number;
  table_name: string;
  op: string;
  row_key: string;
  user_id: string | null;
  old_value: AuditValue | null;
  new_value: AuditValue | null;
  db_role: string;
};

type WriteResult = { error: { code?: string } | null; data: unknown };

function fail(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

function rowsOf(data: unknown): unknown[] {
  if (data == null) return [];
  return Array.isArray(data) ? data : [data];
}

function docker(args: string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

function containerByPort(port: string): string {
  const listed = docker(['ps', '-q']);
  if (listed.status !== 0) fail('docker', String(listed.status));
  const hits: string[] = [];
  for (const id of listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)) {
    const ports = docker(['inspect', '-f', '{{json .NetworkSettings.Ports}}', id]);
    if (ports.status !== 0) continue;
    if (ports.stdout.includes(`"HostPort":"${port}"`)) hits.push(id);
  }
  if (hits.length !== 1) fail('container', port);
  return hits[0] ?? '';
}

function flipAndRestore(cid: string): void {
  const sql = [
    'begin;',
    'set local role service_role;',
    "select set_config('request.jwt.claim.role', 'service_role', true);",
    'do $t8205$',
    'declare v_sys jsonb; v_pub jsonb;',
    'begin',
    "  select value into v_sys from public.system_config where key = 'circuit_enabled';",
    '  update public.system_config',
    "     set value = case when v_sys = 'true'::jsonb then 'false'::jsonb else 'true'::jsonb end",
    "   where key = 'circuit_enabled';",
    "  update public.system_config set value = v_sys where key = 'circuit_enabled';",
    "  select value into v_pub from public.public_config where key = 'wechat_login_enabled';",
    '  update public.public_config',
    "     set value = case when v_pub = 'true'::jsonb then 'false'::jsonb else 'true'::jsonb end",
    "   where key = 'wechat_login_enabled';",
    "  update public.public_config set value = v_pub where key = 'wechat_login_enabled';",
    'end $t8205$;',
    'commit;',
  ].join('\n');
  const run = docker([
    'exec',
    cid,
    'psql',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    sql,
  ]);
  if (run.status !== 0) fail('flip', run.stderr.slice(0, 180).replace(/\s+/g, ' '));
}

async function maxId(admin: SupabaseClient): Promise<number> {
  const got = await admin
    .from('config_audit_log')
    .select('id')
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (got.error) fail('audit', got.error.code);
  const id = got.data?.id;
  return typeof id === 'number' ? id : 0;
}

async function auditSince(
  admin: SupabaseClient,
  since: number,
  rowKey: string,
): Promise<AuditRow[]> {
  const got = await admin
    .from('config_audit_log')
    .select('id,table_name,op,row_key,user_id,old_value,new_value,db_role')
    .gt('id', since)
    .eq('row_key', rowKey)
    .order('id', { ascending: true });
  if (got.error) fail('audit', got.error.code);
  return (got.data ?? []) as AuditRow[];
}

async function configValue(admin: SupabaseClient, table: string, key: string): Promise<unknown> {
  const got = await admin.from(table).select('value').eq('key', key).single();
  if (got.error) fail(table, got.error.code);
  return (got.data as { value?: unknown } | null)?.value;
}

describe('配置修改审计', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  const apiPort = new URL(db.url).port;
  if (apiPort !== '55321') {
    it.skip(`跳过：API 端口是 ${apiPort}，本用例只连 55321`, () => {});
    return;
  }

  beforeAll(() => {
    server.close();
  });

  it('改配置各写审计，anon 与登录用户不可写，service_role 不能改审计行', async () => {
    const admin = serviceClient(db);
    const since = await maxId(admin);
    const circuitBefore = await configValue(admin, 'system_config', 'circuit_enabled');
    const wechatBefore = await configValue(admin, 'public_config', 'wechat_login_enabled');
    const user = await signIn(db, admin, 't8205-u');
    const anon = createClient(db.url, db.anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const rowKey = `qa_daily:${user.id}`;
    let quotaId: number | null = null;
    try {
      flipAndRestore(containerByPort('55322'));
      expect(await configValue(admin, 'system_config', 'circuit_enabled')).toEqual(circuitBefore);
      expect(await configValue(admin, 'public_config', 'wechat_login_enabled')).toEqual(
        wechatBefore,
      );

      const circuit = await auditSince(admin, since, 'circuit_enabled');
      expect(circuit.map((row) => row.op)).toEqual(['UPDATE', 'UPDATE']);
      expect(circuit[0]?.old_value).toMatchObject({ key: 'circuit_enabled', value: circuitBefore });
      expect(circuit[0]?.new_value?.value).not.toEqual(circuitBefore);
      expect(circuit[1]?.old_value).toEqual(circuit[0]?.new_value);
      expect(circuit[1]?.new_value).toMatchObject({ key: 'circuit_enabled', value: circuitBefore });
      expect(
        circuit.every((row) => row.table_name === 'system_config' && row.user_id == null),
      ).toBe(true);
      expect(circuit.every((row) => row.db_role === 'service_role')).toBe(true);

      const wechat = await auditSince(admin, since, 'wechat_login_enabled');
      expect(wechat.map((row) => row.op)).toEqual(['UPDATE', 'UPDATE']);
      expect(wechat[0]?.old_value).toMatchObject({
        key: 'wechat_login_enabled',
        value: wechatBefore,
      });
      expect(wechat[1]?.new_value).toMatchObject({
        key: 'wechat_login_enabled',
        value: wechatBefore,
      });
      expect(
        wechat.every((row) => row.table_name === 'public_config' && row.db_role === 'service_role'),
      ).toBe(true);

      const inserted = await admin
        .from('quota_config')
        .insert({ key: 'qa_daily', default_value: 7, user_id: user.id })
        .select('id')
        .single();
      if (inserted.error || !inserted.data) fail('quota', inserted.error?.code);
      quotaId = inserted.data.id as number;

      const removed = await admin.from('quota_config').delete().eq('id', quotaId).select('id');
      if (removed.error) fail('quota', removed.error.code);
      quotaId = null;

      const quota = await auditSince(admin, since, rowKey);
      expect(quota.map((row) => row.op)).toEqual(['INSERT', 'DELETE']);
      expect(quota[0]).toMatchObject({
        table_name: 'quota_config',
        user_id: user.id,
        old_value: null,
        db_role: 'service_role',
      });
      expect(quota[0]?.new_value).toMatchObject({
        key: 'qa_daily',
        user_id: user.id,
        default_value: 7,
      });
      expect(quota[1]).toMatchObject({
        table_name: 'quota_config',
        user_id: user.id,
        new_value: null,
        db_role: 'service_role',
      });
      expect(quota[1]?.old_value).toMatchObject({
        key: 'qa_daily',
        user_id: user.id,
        default_value: 7,
      });

      const denyKey = `t8205-deny-${user.id}`;
      for (const client of [anon, user.client]) {
        const selected = await client.from('config_audit_log').select('id').limit(1);
        const written = await client.from('config_audit_log').insert({
          table_name: 'system_config',
          op: 'INSERT',
          row_key: denyKey,
        });
        expect(rowsOf(selected.data)).toEqual([]);
        expect(rowsOf(written.data)).toEqual([]);
        if (!selected.error && !written.error) {
          const visible = await admin.from('config_audit_log').select('id').eq('row_key', denyKey);
          expect(visible.data ?? []).toEqual([]);
        }
      }
      const forged = await admin.from('config_audit_log').select('id').eq('row_key', denyKey);
      if (forged.error) fail('audit', forged.error.code);
      expect(forged.data ?? []).toEqual([]);

      const target = circuit[0]?.id;
      if (!target) fail('audit', 'missing');
      const updated: WriteResult = await admin
        .from('config_audit_log')
        .update({ row_key: denyKey })
        .eq('id', target);
      const deleted: WriteResult = await admin.from('config_audit_log').delete().eq('id', target);
      expect(updated.error?.code).toBe('42501');
      expect(deleted.error?.code).toBe('42501');
      const kept = await admin.from('config_audit_log').select('row_key').eq('id', target).single();
      if (kept.error) fail('audit', kept.error.code);
      expect(kept.data?.row_key).toBe('circuit_enabled');
    } finally {
      if (quotaId != null) await admin.from('quota_config').delete().eq('id', quotaId);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);
});
