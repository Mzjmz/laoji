/**
 * L1：本机 API 55321、库 55322。两个 l1rls- 用户由 admin API 创建。
 * 公共表在运行时从 pg_class / pg_policies 枚举：有 user_id，或策略里写 auth.uid()。
 * 给 A 每张表一行、每个桶一个对象。B 用 anon key 签出会话（不是 service role）
 * 对 A 做 select / update / delete / 按 A 插入。anon 无会话。读到 0 行且改到 0 行。
 * 只删除 l1rls- 用户和这些用户目录下的对象。
 */
import { spawnSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { gate, serviceClient, type LocalDb } from './local';
import { SEED_FN } from './rls-cross-user.seed';

const opened = gate();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAIL = /^l1rls-[ab]-[0-9a-f-]{36}@example\.com$/i;
const MUST = [
  'ai_task',
  'category',
  'conversation',
  'entry',
  'entry_embedding',
  'event',
  'export_job',
  'job_card',
  'llm_call_log',
  'message',
  'ppt_project',
  'profile',
  'quota_config',
  'quota_reservation',
  'quota_usage',
  'quota_warn_log',
  'space',
  'upload_file',
];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const ZIP = Buffer.from([
  0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

type Seed = {
  table: string;
  owner: string;
  rls: boolean;
  intrude: Record<string, unknown>;
  patch: Record<string, unknown>;
  snapshot: string;
};
type Bucket = { id: string; mimes: string[] | null };
type Pack = { tables: Seed[]; storageRls: boolean; buckets: Bucket[] };
type Op = { error: { code?: string; message?: string } | null; data: unknown };

function redact(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9._-]{10,}/g, '[redacted]')
    .replace(/l1rls-[ab]-[0-9a-f-]{36}@example\.com/gi, '[user]')
    .slice(0, 500);
}
function docker(
  args: string[],
  input?: string,
): { status: number; stdout: string; stderr: string } {
  const run = spawnSync('docker', args, {
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}
function container55322(): string {
  const listed = docker(['ps', '-q']);
  if (listed.status !== 0) throw new Error('docker ps');
  const hits: string[] = [];
  for (const id of listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)) {
    const ports = docker(['inspect', '-f', '{{json .NetworkSettings.Ports}}', id]);
    if (ports.status === 0 && ports.stdout.includes('"HostPort":"55322"')) hits.push(id);
  }
  if (hits.length !== 1) throw new Error('55322 container');
  return hits[0] ?? '';
}
function psql(cid: string, sql: string): string {
  const run = docker(
    [
      'exec',
      '-i',
      cid,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
      '-tA',
    ],
    sql,
  );
  if (run.status !== 0) throw new Error(redact(run.stderr || run.stdout || 'psql'));
  const lines = run.stdout
    .replaceAll('\r', '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? '';
}
function rowsOf(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  return data == null ? [] : [data];
}
function closed(res: Op): 'ok' | 'hole' | 'bad' {
  if (rowsOf(res.data).length > 0) return 'hole';
  if (!res.error) return 'ok';
  if (res.error.code === '42501') return 'ok';
  if (/permission denied|row-level security/i.test(res.error.message ?? '')) return 'ok';
  return 'bad';
}
type Builder = {
  select(cols?: string): Builder & Promise<Op & { count: number | null }>;
  insert(row: Record<string, unknown>): Builder;
  update(row: Record<string, unknown>): Builder;
  delete(): Builder;
  eq(col: string, val: string): Builder & Promise<Op>;
  limit(n: number): Builder & Promise<Op>;
};
function from(client: SupabaseClient, table: string): Builder {
  return client.from(table) as unknown as Builder;
}

async function makeUser(db: LocalDb, admin: SupabaseClient, role: 'a' | 'b') {
  const email = `l1rls-${role}-${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user)
    throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
  const client = createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session)
    throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
  return { id: created.data.user.id, email, client };
}
function sweepIds(cid: string): string[] {
  const raw = psql(
    cid,
    "select coalesce(string_agg(id::text, ','), '') from auth.users where email like 'l1rls-%'",
  );
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}
function sweepRows(cid: string, ids: string[]): void {
  for (const id of ids) if (!UUID.test(id)) throw new Error('sweep id');
  if (ids.length === 0) return;
  const list = ids.map((id) => `'${id}'`).join(',');
  // storage.protect_delete 禁止 SQL 删除。对象走 Storage API。event / llm_call_log 是 ON DELETE SET NULL。
  psql(
    cid,
    `delete from public.event where user_id::text in (${list});
     delete from public.llm_call_log where user_id::text in (${list});`,
  );
}
async function sweepStorage(admin: SupabaseClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const buckets = await admin.storage.listBuckets();
  if (buckets.error) throw new Error(`buckets ${buckets.error.statusCode ?? 'fail'}`);
  for (const bucket of buckets.data ?? []) {
    for (const id of ids) {
      const listed = await admin.storage.from(bucket.id).list(id, { limit: 100 });
      if (listed.error) throw new Error(`storage list ${listed.error.statusCode ?? 'fail'}`);
      const names = (listed.data ?? []).flatMap((entry) =>
        entry.name ? [`${id}/${entry.name}`] : [],
      );
      if (names.length === 0) continue;
      const gone = await admin.storage.from(bucket.id).remove(names);
      if (gone.error) throw new Error(`storage remove ${gone.error.statusCode ?? 'fail'}`);
    }
  }
}
async function sweep(admin: SupabaseClient, cid: string): Promise<number> {
  const ids = sweepIds(cid);
  await sweepStorage(admin, ids);
  sweepRows(cid, ids);
  for (const id of ids) {
    const gone = await admin.auth.admin.deleteUser(id);
    if (gone.error) throw new Error(`cleanup user ${gone.error.code ?? 'failed'}`);
  }
  return ids.length;
}
function bodyFor(mimes: string[] | null): { type: string; body: Buffer } {
  const allowed = mimes ?? [];
  const pick = (type: string) => allowed.length === 0 || allowed.includes(type);
  if (pick('text/plain')) return { type: 'text/plain', body: Buffer.from('l1rls\n') };
  if (pick('text/markdown')) return { type: 'text/markdown', body: Buffer.from('l1rls\n') };
  if (pick('image/png')) return { type: 'image/png', body: PNG };
  if (pick('application/zip')) return { type: 'application/zip', body: ZIP };
  if (pick('application/pdf'))
    return { type: 'application/pdf', body: Buffer.from('%PDF-1.1\n%%EOF\n') };
  const type = allowed[0] ?? 'application/octet-stream';
  return { type, body: Buffer.from('l1rls\n') };
}
function seedSql(uid: string, email: string): string {
  if (!UUID.test(uid) || !MAIL.test(email)) throw new Error('seed args');
  return `set timezone to 'UTC';\nset client_min_messages to warning;\n${SEED_FN}\nselect json_build_object('tables', pg_temp.l1_seed('${uid}'::uuid, '${email}'), 'storage_rls', (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'storage' and c.relname = 'objects'), 'buckets', (select coalesce(json_agg(json_build_object('id', b.id, 'mimes', b.allowed_mime_types) order by b.id), '[]'::json) from storage.buckets b));\n`;
}
function loadPack(cid: string, uid: string, email: string): Pack {
  const parsed = JSON.parse(psql(cid, seedSql(uid, email))) as {
    tables: Seed[];
    storage_rls: boolean;
    buckets: Bucket[];
  };
  return { tables: parsed.tables, storageRls: parsed.storage_rls, buckets: parsed.buckets };
}
function liveSnap(
  cid: string,
  seeds: Seed[],
  uid: string,
): Map<string, { n: number; snap: string }> {
  if (!UUID.test(uid)) throw new Error('uid');
  const parts = seeds.map((row) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(row.table) || !/^[a-z_][a-z0-9_]*$/.test(row.owner)) {
      throw new Error('ident');
    }
    return `select '${row.table}' as tbl, count(*)::int as n, coalesce(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text), '') as snap from public.${row.table} t where t.${row.owner} = '${uid}'::uuid`;
  });
  const raw = psql(
    cid,
    `set timezone to 'UTC';\nselect coalesce(json_agg(json_build_object('tbl', tbl, 'n', n, 'snap', snap)), '[]'::json) from (${parts.join(' union all ')}) s;`,
  );
  const map = new Map<string, { n: number; snap: string }>();
  for (const row of JSON.parse(raw) as { tbl: string; n: number; snap: string }[]) {
    map.set(row.tbl, { n: row.n, snap: row.snap });
  }
  return map;
}

describe('跨用户 RLS：B 与 anon 碰不到 A 的行和对象', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  let cid = '';
  let admin: SupabaseClient | undefined;

  afterAll(async () => {
    if (!cid || !admin) return;
    const swept = await sweep(admin, cid);
    console.log(`swept-after ${swept}`);
  }, 30_000);

  it('每张用户表和每个桶都是 0 行读、0 行改', async () => {
    if (new URL(db.url).port !== '55321') throw new Error('api port');
    cid = container55322();
    admin = serviceClient(db);
    const swept = await sweep(admin, cid);
    console.log(`swept-before ${swept}`);
    const a = await makeUser(db, admin, 'a');
    const b = await makeUser(db, admin, 'b');
    const pack = loadPack(cid, a.id, a.email);
    const names = pack.tables.map((row) => row.table).sort();
    for (const name of MUST) expect(names, name).toContain(name);
    console.log(`tables ${names.join(',')}`);
    console.log(`buckets ${pack.buckets.map((bucket) => bucket.id).join(',')}`);
    // 用户表或 storage.objects 没开 RLS 是真洞。发现时改成 it.fails，并写 DEFECT。
    expect(pack.tables.filter((row) => !row.rls).map((row) => row.table)).toEqual([]);
    expect(pack.storageRls).toBe(true);
    const failures: string[] = [];
    const anon = createClient(db.url, db.anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const row of pack.tables) {
      const read = await from(b.client, row.table).select('*').eq(row.owner, a.id);
      const readJudge = closed(read);
      if (readJudge === 'bad') throw new Error(`${row.table} select ${read.error?.code ?? 'bad'}`);
      if (readJudge === 'hole') failures.push(`${row.table} select`);
      const updated = await from(b.client, row.table)
        .update(row.patch)
        .eq(row.owner, a.id)
        .select('*');
      const updateJudge = closed(updated);
      if (updateJudge === 'bad')
        throw new Error(`${row.table} update ${updated.error?.code ?? 'bad'}`);
      if (updateJudge === 'hole') failures.push(`${row.table} update`);
      const removed = await from(b.client, row.table).delete().eq(row.owner, a.id).select('*');
      const deleteJudge = closed(removed);
      if (deleteJudge === 'bad')
        throw new Error(`${row.table} delete ${removed.error?.code ?? 'bad'}`);
      if (deleteJudge === 'hole') failures.push(`${row.table} delete`);
      const inserted = await from(b.client, row.table).insert(row.intrude).select('*');
      const insertJudge = closed(inserted);
      const profileKey = row.table === 'profile' && inserted.error?.code === '23505';
      if (insertJudge === 'bad' && !profileKey)
        throw new Error(`${row.table} insert ${inserted.error?.code ?? 'bad'}`);
      if (insertJudge === 'hole') failures.push(`${row.table} insert`);
      const anonRead = await from(anon, row.table).select(row.owner).limit(1);
      if (anonRead.error) {
        if (
          anonRead.error.code !== '42501' &&
          !/permission denied|row-level security/i.test(anonRead.error.message ?? '')
        ) {
          throw new Error(
            `${row.table} anon ${anonRead.error.code ?? redact(anonRead.error.message ?? 'bad')}`,
          );
        }
      } else if (rowsOf(anonRead.data).length > 0) failures.push(`${row.table} anon`);
    }
    const after = liveSnap(cid, pack.tables, a.id);
    for (const row of pack.tables) {
      const live = after.get(row.table);
      // config_audit_log is append-only and the quota_config seed row writes an audit row through a trigger,
      // so its count grows legitimately after the seed. The seeded row must still be there, unchanged.
      const audit = row.table === 'config_audit_log';
      if (
        !live ||
        (audit
          ? live.n < 1 || !live.snap.includes(row.snapshot)
          : live.n !== 1 || live.snap !== row.snapshot)
      )
        failures.push(`${row.table} changed`);
    }
    const placed: { bucket: string; key: string; body: Buffer; type: string }[] = [];
    for (const bucket of pack.buckets) {
      if (!/^[a-z0-9_-]+$/.test(bucket.id)) throw new Error('bucket');
      const file = bodyFor(bucket.mimes);
      const key = `${a.id}/l1rls-${bucket.id}`;
      const up = await admin.storage
        .from(bucket.id)
        .upload(key, file.body, { contentType: file.type, upsert: false });
      if (up.error) throw new Error(`storage ${bucket.id} ${up.error.statusCode ?? 'fail'}`);
      placed.push({ bucket: bucket.id, key, body: file.body, type: file.type });
    }
    try {
      for (const item of placed) {
        const own = await admin.storage.from(item.bucket).download(item.key);
        if (own.error || !own.data) throw new Error(`storage ${item.bucket} missing`);
        const stolenBody = Buffer.concat([item.body, Buffer.from('x')]);
        const proved = await admin.storage
          .from(item.bucket)
          .update(item.key, stolenBody, { contentType: item.type });
        if (proved.error)
          throw new Error(`storage ${item.bucket} proof ${proved.error.statusCode ?? 'fail'}`);
        const back = await admin.storage
          .from(item.bucket)
          .update(item.key, item.body, { contentType: item.type });
        if (back.error)
          throw new Error(`storage ${item.bucket} restore ${back.error.statusCode ?? 'fail'}`);
        const stolen = await b.client.storage.from(item.bucket).download(item.key);
        if (stolen.data) failures.push(`${item.bucket} download`);
        const listed = await b.client.storage.from(item.bucket).list(a.id, { limit: 100 });
        const namesIn = (listed.data ?? []).map((entry) => entry.name);
        if (namesIn.includes(`l1rls-${item.bucket}`)) failures.push(`${item.bucket} list`);
        const changed = await b.client.storage
          .from(item.bucket)
          .update(item.key, stolenBody, { contentType: item.type });
        if (changed.data) failures.push(`${item.bucket} update`);
        const removed = await b.client.storage.from(item.bucket).remove([item.key]);
        if (removed.data?.length) failures.push(`${item.bucket} delete`);
        const intrudeKey = `${a.id}/l1rls-intrude-${item.bucket}`;
        const intrude = await b.client.storage
          .from(item.bucket)
          .upload(intrudeKey, stolenBody, { contentType: item.type, upsert: false });
        if (intrude.data) failures.push(`${item.bucket} insert`);
        const anonGet = await anon.storage.from(item.bucket).download(item.key);
        if (anonGet.data) failures.push(`${item.bucket} anon`);
        const still = await admin.storage.from(item.bucket).download(item.key);
        if (still.error || !still.data) failures.push(`${item.bucket} lost`);
        else if (!Buffer.from(await still.data.arrayBuffer()).equals(item.body))
          failures.push(`${item.bucket} bytes`);
        const extra = await admin.storage.from(item.bucket).download(intrudeKey);
        if (extra.data) failures.push(`${item.bucket} intrude`);
      }
    } finally {
      for (const item of placed) {
        await admin.storage
          .from(item.bucket)
          .remove([item.key, `${a.id}/l1rls-intrude-${item.bucket}`]);
      }
    }
    console.log(failures.length === 0 ? 'probes closed' : `probes ${failures.join(',')}`);
    expect(failures, failures.join(', ')).toEqual([]);
  }, 120_000);
});
