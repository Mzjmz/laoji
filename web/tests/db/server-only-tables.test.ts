import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/**
 * 真库：0005/0006/0008 写明无策略、仅 service_role 的 7 张表。
 * gate() 只认本机 URL；没有本机 URL 时跳过，不连接远程库。
 * 服务角色先各插一行哨兵。anon 与已登录用户的 select/insert/update/delete
 * 必须被拒绝或返回 0 行。之后哨兵仍在且不变。afterAll 只删本次行和测试用户。
 */
const opened = gate();
const ISSUED = '2099-01-01T00:00:00.000Z';
const OPS = ['select', 'insert', 'update', 'delete'] as const;

type OpName = (typeof OPS)[number];
type Filter = Record<string, string | number | boolean>;
type Row = Record<string, unknown>;
type OpResult = { error: { code?: string } | null; data: unknown };
interface Builder extends PromiseLike<OpResult> {
  select(columns?: string): Builder;
  insert(row: Row): Builder;
  update(row: Row): Builder;
  delete(): Builder;
  eq(column: string, value: string | number | boolean): Builder;
  like(column: string, pattern: string): Builder;
  maybeSingle(): Promise<OpResult>;
  single(): Promise<OpResult>;
}
type Spec = {
  table: string;
  cols: string;
  seed: Row;
  filter: Filter;
  patch: Row;
  intrude: Row;
  intrudeFilter: Filter;
};
type Probe = Spec & { snapshot: string };
type Ready = { admin: SupabaseClient; anon: SupabaseClient; user: SupabaseClient; probes: Probe[] };

function from(client: SupabaseClient, table: string): Builder {
  return client.from(table) as unknown as Builder;
}

function where(query: Builder, filter: Filter): Builder {
  let next = query;
  for (const [column, value] of Object.entries(filter)) next = next.eq(column, value);
  return next;
}

function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canon(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function expectClosed(res: OpResult, label: string) {
  const rows = Array.isArray(res.data) ? res.data : res.data == null ? [] : [res.data];
  if (res.error) expect(res.error.code, label).toBe('42501');
  expect(rows, label).toEqual([]);
}

function specs(userId: string, mark: string): Spec[] {
  const email = `${mark}@example.com`;
  const other = `${mark}.x@example.com`;
  const stolen = `${mark}.x`;
  return [
    {
      table: 'system_config',
      cols: 'key,value',
      seed: { key: mark, value: { t74: 'sentinel' } },
      filter: { key: mark },
      patch: { value: { t74: 'changed' } },
      intrude: { key: stolen, value: { t74: 'stolen' } },
      intrudeFilter: { key: stolen },
    },
    {
      table: 'invite_whitelist',
      cols: 'email,invited_at,note',
      seed: { email, note: 'sentinel' },
      filter: { email },
      patch: { note: 'changed' },
      intrude: { email: other, note: 'stolen' },
      intrudeFilter: { email: other },
    },
    {
      table: 'otp_send_log',
      cols: 'id,email,ip,success,created_at',
      seed: { email, ip: '203.0.113.10', success: false },
      filter: { email },
      patch: { success: true },
      intrude: { email: other, ip: '203.0.113.11', success: true },
      intrudeFilter: { email: other },
    },
    {
      table: 'otp_verify_attempt',
      cols: 'id,email,code_issued_at,fail_count,invalidated_at,verified_at,updated_at',
      seed: { email, code_issued_at: ISSUED, fail_count: 1 },
      filter: { email },
      patch: { fail_count: 4 },
      intrude: { email: other, code_issued_at: ISSUED, fail_count: 0 },
      intrudeFilter: { email: other },
    },
    {
      table: 'quota_warn_log',
      cols: 'user_id,kind,quota_date,created_at',
      seed: { user_id: userId, kind: mark, quota_date: '2099-01-01' },
      filter: { user_id: userId, kind: mark },
      patch: { created_at: '2000-01-01T00:00:00.000Z' },
      intrude: { user_id: userId, kind: stolen, quota_date: '2099-01-02' },
      intrudeFilter: { user_id: userId, kind: stolen },
    },
    {
      table: 'rate_limit_counter',
      cols: 'key,window_start,count',
      seed: { key: mark, window_start: ISSUED, count: 3 },
      filter: { key: mark },
      patch: { count: 99 },
      intrude: { key: stolen, window_start: ISSUED, count: 1 },
      intrudeFilter: { key: stolen },
    },
    {
      table: 'test_config_override',
      cols: 'id,key,value,scope_user_id,expires_at,updated_at',
      seed: { key: mark, value: { t74: 1 } },
      filter: { key: mark },
      patch: { value: { t74: 2 } },
      intrude: { key: stolen, value: { t74: 9 } },
      intrudeFilter: { key: stolen },
    },
  ];
}

async function runOp(client: SupabaseClient, probe: Probe, op: OpName): Promise<OpResult> {
  const base = from(client, probe.table);
  if (op === 'select') return where(base.select(probe.cols), probe.filter);
  if (op === 'insert') return base.insert(probe.intrude).select(probe.cols);
  if (op === 'update') return where(base.update(probe.patch), probe.filter).select(probe.cols);
  return where(base.delete(), probe.filter).select(probe.cols);
}

describe('仅 service_role 的 7 张表', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  const mark = `t74s.${crypto.randomUUID()}`;
  let admin: SupabaseClient | undefined;
  let userId: string | undefined;
  let ready: Ready | undefined;

  beforeAll(async () => {
    const svc = serviceClient(db);
    admin = svc;
    const signed = await signIn(db, svc, 't74s');
    userId = signed.id;
    const probes: Probe[] = [];
    for (const spec of specs(signed.id, mark)) {
      const inserted = await from(svc, spec.table).insert(spec.seed).select(spec.cols).single();
      if (inserted.error || inserted.data == null) {
        throw new Error(`seed ${spec.table} ${inserted.error?.code ?? 'failed'}`);
      }
      probes.push({ ...spec, snapshot: canon(inserted.data) });
    }
    ready = {
      admin: svc,
      anon: createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
      user: signed.client,
      probes,
    };
  }, 30_000);

  afterAll(async () => {
    const svc = admin;
    if (!svc) return;
    const tables: Array<[string, (query: Builder) => Builder]> = [
      ['system_config', (query) => query.like('key', `${mark}%`)],
      ['invite_whitelist', (query) => query.like('email', `${mark}%`)],
      ['otp_send_log', (query) => query.like('email', `${mark}%`)],
      ['otp_verify_attempt', (query) => query.like('email', `${mark}%`)],
      ['rate_limit_counter', (query) => query.like('key', `${mark}%`)],
      ['test_config_override', (query) => query.like('key', `${mark}%`)],
    ];
    for (const [table, apply] of tables) {
      const removed = await apply(from(svc, table).delete());
      if (removed.error) throw new Error(`cleanup ${table} ${removed.error.code ?? 'failed'}`);
    }
    if (userId) {
      const warns = await from(svc, 'quota_warn_log').delete().eq('user_id', userId);
      if (warns.error) throw new Error(`cleanup quota_warn_log ${warns.error.code ?? 'failed'}`);
      const gone = await svc.auth.admin.deleteUser(userId);
      if (gone.error) throw new Error(`cleanup user ${gone.error.code ?? 'failed'}`);
    }
  }, 30_000);

  it('anon 与已登录用户对 7 张仅 service_role 表的读写都被拒绝或返回 0 行，哨兵仍在且不变', async () => {
    const ctx = ready;
    if (!ctx) throw new Error('setup');
    expect(ctx.probes).toHaveLength(7);
    const roles = [
      { name: 'anon', client: ctx.anon },
      { name: 'user', client: ctx.user },
    ] as const;
    let checks = 0;
    for (const role of roles) {
      for (const probe of ctx.probes) {
        for (const op of OPS) {
          expectClosed(await runOp(role.client, probe, op), `${probe.table} ${role.name} ${op}`);
          checks += 1;
        }
      }
    }
    expect(checks).toBe(7 * 2 * 4);
    for (const probe of ctx.probes) {
      const again = await where(
        from(ctx.admin, probe.table).select(probe.cols),
        probe.filter,
      ).maybeSingle();
      expect(again.error, probe.table).toBeNull();
      expect(again.data, probe.table).not.toBeNull();
      expect(canon(again.data), probe.table).toBe(probe.snapshot);
      const leaked = await where(
        from(ctx.admin, probe.table).select(probe.cols),
        probe.intrudeFilter,
      ).maybeSingle();
      expect(leaked.error, `${probe.table} intrude`).toBeNull();
      expect(leaked.data, `${probe.table} intrude`).toBeNull();
    }
  }, 60_000);
});
