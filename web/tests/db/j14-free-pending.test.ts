/**
 * 本地 job_card.j14_free_pending。条件 UPDATE 只让 pending 且未使用的本卡抢到。
 * 不打远程库。不打印密钥。只删本用例插入的行。
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseJobCardRepo } from '@/server/prep/repo/supabase';
import type { CardRedactFailReason, CardRedactStatus, JobCardRow } from '@/server/prep/repo/types';
import { gate, serviceClient, signIn, type LocalDb } from './local';

const ROOT = path.resolve(__dirname, '../../..');
const UP21 = path.join(ROOT, 'supabase/migrations/0021_job_card_j14_free_pending.sql');
const DOWN21 = path.join(ROOT, 'supabase/migrations/down/0021_job_card_j14_free_pending.down.sql');
const UP22 = path.join(ROOT, 'supabase/migrations/0022_job_card_j14_free_consume_grant.sql');
const DOWN22 = path.join(
  ROOT,
  'supabase/migrations/down/0022_job_card_j14_free_consume_grant.down.sql',
);

const opened = gate();
const JD = '岗'.repeat(50);
const SNAP = '熟悉 Java 并发与 JVM 调优，负责过交易链路。';

type Stored = {
  j14_free_pending: boolean;
  j14_free_regen_used: boolean;
  analyze_status: string;
  redact_status: string | null;
  deleted_at: string | null;
};

function edit(
  row: JobCardRow,
  redact_status: CardRedactStatus,
  redact_fail_reason: CardRedactFailReason,
  resume_snapshot: string | null,
) {
  return {
    title: row.title,
    company: row.company,
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    resume_snapshot,
    self_intro: row.self_intro,
    stale: row.stale,
    updated_at: row.updated_at,
    redact_status,
    redact_fail_reason,
  };
}

async function columns(admin: SupabaseClient, id: string): Promise<Stored> {
  const row = await admin
    .from('job_card')
    .select('j14_free_pending,j14_free_regen_used,analyze_status,redact_status,deleted_at')
    .eq('id', id)
    .single();
  if (row.error || !row.data) throw new Error(`job_card ${row.error?.code ?? 'missing'}`);
  return row.data as Stored;
}

function docker(args: string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

function containerByPort(port: string): string {
  const listed = docker(['ps', '-q']);
  expect(listed.status, listed.stderr.slice(0, 200)).toBe(0);
  const hits: string[] = [];
  for (const id of listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)) {
    const ports = docker(['inspect', '-f', '{{json .NetworkSettings.Ports}}', id]);
    if (ports.status !== 0) continue;
    if (ports.stdout.includes(`"HostPort":"${port}"`)) hits.push(id);
  }
  expect(hits, port).toHaveLength(1);
  return hits[0] ?? '';
}

function psql(cid: string, database: string, sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      [
        'exec',
        cid,
        'psql',
        '-U',
        'postgres',
        '-d',
        database,
        '-v',
        'ON_ERROR_STOP=1',
        '-tA',
        '-c',
        sql,
      ],
      { windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (buf: Buffer) => {
      stdout += buf.toString();
    });
    child.stderr?.on('data', (buf: Buffer) => {
      stderr += buf.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(stderr.slice(0, 600) || `psql ${code}`));
      else resolve(stdout.replaceAll('\r', '').trim());
    });
  });
}

function applySqlFile(cid: string, database: string, file: string): void {
  const remote = `/tmp/${path.basename(file)}`;
  const copied = docker(['cp', file, `${cid}:${remote}`]);
  expect(copied.status, copied.stderr.slice(0, 400)).toBe(0);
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
    '-f',
    remote,
  ]);
  expect(run.status, `${path.basename(file)}\n${run.stderr.slice(0, 800)}`).toBe(0);
}

/**
 * 四个迁移文件放进同一个事务。提交前别的会话拿不到 ACCESS EXCLUSIVE，
 * 看不到 j14_free_pending 被删掉的中间态。失败则整段回滚。
 */
function applySqlFilesOneTx(cid: string, database: string, files: readonly string[]): void {
  const args = [
    'exec',
    cid,
    'psql',
    '-U',
    'postgres',
    '-d',
    database,
    '-v',
    'ON_ERROR_STOP=1',
    '--single-transaction',
  ];
  for (const file of files) {
    const remote = `/tmp/${path.basename(file)}`;
    const copied = docker(['cp', file, `${cid}:${remote}`]);
    expect(copied.status, copied.stderr.slice(0, 400)).toBe(0);
    args.push('-f', remote);
  }
  const run = docker(args);
  expect(run.status, run.stderr.slice(0, 800)).toBe(0);
}

/** 0021 与 0022 都在 up。0022 幂等。有迁移历史表时补一行，没有就跳过。 */
async function ensureConsumeGrants(cid: string, database: string): Promise<void> {
  applySqlFile(cid, database, UP21);
  applySqlFile(cid, database, UP22);
  const history = await psql(
    cid,
    database,
    "select case when to_regclass('supabase_migrations.schema_migrations') is null then 'no' else 'yes' end",
  );
  if (history !== 'yes') return;
  const dir = mkdtempSync(path.join(tmpdir(), 't70-03-'));
  const record = path.join(dir, 'record-0022.sql');
  try {
    const body = readFileSync(UP22, 'utf8');
    writeFileSync(
      record,
      `insert into supabase_migrations.schema_migrations (version, name, statements)
select '0022', 'job_card_j14_free_consume_grant', array[$t7003$${body}$t7003$]
where not exists (
  select 1 from supabase_migrations.schema_migrations where version = '0022'
);\n`,
    );
    applySqlFile(cid, database, record);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function eligibleId(repo: SupabaseJobCardRepo, userId: string): Promise<string> {
  const created = await repo.create({ user_id: userId, title: '免费位', jd_text: JD });
  const failed = await repo.writeEdit(userId, created.id, edit(created, 'failed', 'timeout', null));
  if (!failed) throw new Error('failed missing');
  const granted = await repo.writeEdit(userId, created.id, edit(failed, 'ok', null, SNAP));
  if (!granted) throw new Error('grant missing');
  return created.id;
}

describe('job_card.j14_free_pending 落在本地库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(async () => {
    server.close();
    await ensureConsumeGrants(containerByPort('55322'), 'postgres');
    await ensureConsumeGrants(containerByPort('54329'), 'laoji_test');
  }, 60_000);

  it('默认 false；failed 再换成有快照的 ok 才 pending；条件领取只成功一次', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'j14pending');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    try {
      const created = await repo.create({ user_id: user.id, title: '免费位', jd_text: JD });
      cardIds.push(created.id);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: false,
      });

      const ordinary = await repo.writeEdit(user.id, created.id, edit(created, 'ok', null, SNAP));
      if (!ordinary) throw new Error('ordinary missing');
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        redact_status: 'ok',
      });

      const failed = await repo.writeEdit(
        user.id,
        created.id,
        edit(ordinary, 'failed', 'strong_rule_hit', SNAP),
      );
      if (!failed) throw new Error('failed missing');
      expect((await columns(admin, created.id)).j14_free_pending).toBe(false);

      const granted = await repo.writeEdit(user.id, created.id, edit(failed, 'ok', null, SNAP));
      if (!granted) throw new Error('grant missing');
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        redact_status: 'ok',
        analyze_status: 'none',
      });

      expect(await repo.claimJ14FreeRegen(user.id, created.id)).toBe(true);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });
      expect(await repo.claimJ14FreeRegen(user.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);

  it('跨用户和软删的条件更新匹配 0 行，标志保持原样', async () => {
    const admin = serviceClient(db);
    const owner = await signIn(db, admin, 'j14owner');
    const other = await signIn(db, admin, 'j14other');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    try {
      const created = await repo.create({ user_id: owner.id, title: '别人的卡', jd_text: JD });
      cardIds.push(created.id);
      const failed = await repo.writeEdit(
        owner.id,
        created.id,
        edit(created, 'failed', 'timeout', null),
      );
      if (!failed) throw new Error('failed missing');
      const granted = await repo.writeEdit(owner.id, created.id, edit(failed, 'ok', null, SNAP));
      if (!granted) throw new Error('grant missing');

      expect(await repo.claimJ14FreeRegen(other.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
        deleted_at: null,
      });

      const removed = await repo.delete(owner.id, created.id);
      if (!removed) throw new Error('delete missing');
      expect(await repo.claimJ14FreeRegen(owner.id, created.id)).toBe(false);
      expect(await columns(admin, created.id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
      });
      expect((await columns(admin, created.id)).deleted_at).not.toBeNull();
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(other.id);
      await admin.auth.admin.deleteUser(owner.id);
    }
  }, 30_000);

  it('并发两次条件更新只有一次返回行', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'j14race');
    const repo = new SupabaseJobCardRepo(admin);
    const other = new SupabaseJobCardRepo(serviceClient(db));
    const cardIds: string[] = [];
    try {
      const id = await eligibleId(repo, user.id);
      cardIds.push(id);
      const [left, right] = await Promise.all([
        repo.claimJ14FreeRegen(user.id, id),
        other.claimJ14FreeRegen(user.id, id),
      ]);
      expect([left, right].filter(Boolean)).toHaveLength(1);
      expect(await columns(admin, id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });

      const cid = containerByPort('55322');
      const sqlUser = crypto.randomUUID();
      const sqlCard = crypto.randomUUID();
      try {
        await psql(cid, 'postgres', `insert into auth.users (id) values ('${sqlUser}')`);
        await psql(
          cid,
          'postgres',
          `insert into public.job_card (id, user_id, title, jd_text, j14_free_pending, j14_free_regen_used)
         values ('${sqlCard}', '${sqlUser}', 'sql-race', repeat('x', 50), true, false)`,
        );
        const claim = `update public.job_card
        set j14_free_regen_used = true, j14_free_pending = false, analyze_status = 'generating'
        where id = '${sqlCard}' and user_id = '${sqlUser}' and deleted_at is null
          and j14_free_pending and not j14_free_regen_used
        returning id`;
        const [a, b] = await Promise.all([
          psql(cid, 'postgres', claim),
          psql(cid, 'postgres', claim),
        ]);
        const won = (text: string) =>
          text.split(/\r?\n/).some((line) => /^[0-9a-f-]{36}$/i.test(line.trim()));
        expect([a, b].filter(won)).toHaveLength(1);
        expect(
          await psql(
            cid,
            'postgres',
            `select j14_free_pending::text || ',' || j14_free_regen_used::text || ',' || analyze_status
           from public.job_card where id = '${sqlCard}'`,
          ),
        ).toBe('false,true,generating');
      } finally {
        await psql(cid, 'postgres', `delete from auth.users where id = '${sqlUser}'`);
      }
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);

  it('消费语句失败时 pending 与 used 保持消费前的值', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'j14fail');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    const cid = containerByPort('55322');
    const probe = `alter table public.job_card drop constraint if exists job_card_j14_consume_probe;
alter table public.job_card add constraint job_card_j14_consume_probe
  check (not (j14_free_regen_used and j14_free_pending = false and analyze_status = 'generating')) not valid`;
    try {
      const id = await eligibleId(repo, user.id);
      cardIds.push(id);
      await psql(cid, 'postgres', probe);
      await expect(repo.claimJ14FreeRegen(user.id, id)).rejects.toThrow(/23514/);
      expect(await columns(admin, id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
      });
    } finally {
      await psql(
        cid,
        'postgres',
        'alter table public.job_card drop constraint if exists job_card_j14_consume_probe',
      );
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);

  it('客户端不能直接改消费两列，服务端条件更新仍然成功', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'j14grant');
    const repo = new SupabaseJobCardRepo(admin);
    const cardIds: string[] = [];
    try {
      const id = await eligibleId(repo, user.id);
      cardIds.push(id);
      const consumed = await user.client
        .from('job_card')
        .update({
          j14_free_regen_used: true,
          j14_free_pending: false,
          analyze_status: 'generating',
        })
        .eq('id', id)
        .select('id');
      expect(consumed.error?.code).toBe('42501');
      expect(await columns(admin, id)).toMatchObject({
        j14_free_pending: true,
        j14_free_regen_used: false,
        analyze_status: 'none',
      });

      const titled = await user.client
        .from('job_card')
        .update({ title: '改标题' })
        .eq('id', id)
        .select('title');
      expect(titled.error).toBeNull();
      expect(titled.data?.[0]?.title).toBe('改标题');

      const planted = await user.client
        .from('job_card')
        .insert({ user_id: user.id, title: '自授', jd_text: JD, j14_free_pending: true })
        .select('id');
      expect(planted.error?.code).toBe('42501');

      const plain = await user.client
        .from('job_card')
        .insert({ user_id: user.id, title: '普通', jd_text: JD })
        .select('id');
      expect(plain.error).toBeNull();
      const plainId = plain.data?.[0]?.id;
      if (plainId) cardIds.push(plainId);

      expect(await repo.claimJ14FreeRegen(user.id, id)).toBe(true);
      expect(await columns(admin, id)).toMatchObject({
        j14_free_pending: false,
        j14_free_regen_used: true,
        analyze_status: 'generating',
      });
    } finally {
      for (const id of cardIds) await admin.from('job_card').delete().eq('id', id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);

  it('up down up 不重置已有 used', async () => {
    const targets = [
      { port: '55322', database: 'postgres' },
      { port: '54329', database: 'laoji_test' },
    ];
    for (const target of targets) {
      const cid = containerByPort(target.port);
      const userId = crypto.randomUUID();
      const cardId = crypto.randomUUID();
      try {
        await psql(cid, target.database, `insert into auth.users (id) values ('${userId}')`);
        await psql(
          cid,
          target.database,
          `insert into public.job_card (id, user_id, title, jd_text, j14_free_regen_used, j14_free_pending)
           values ('${cardId}', '${userId}', 'keep-used', repeat('x', 50), true, true)`,
        );
        await psql(
          cid,
          target.database,
          'alter table public.job_card drop constraint if exists job_card_j14_consume_probe',
        );
        applySqlFilesOneTx(cid, target.database, [DOWN22, DOWN21, UP21, UP22]);
        expect(
          await psql(
            cid,
            target.database,
            `select j14_free_regen_used::text || ',' || j14_free_pending::text
             from public.job_card where id = '${cardId}'`,
          ),
        ).toBe('true,false');
        expect(
          await psql(
            cid,
            target.database,
            `select has_column_privilege('authenticated', 'public.job_card', 'j14_free_regen_used', 'UPDATE')::text
               || ',' || has_column_privilege('authenticated', 'public.job_card', 'title', 'UPDATE')::text
               || ',' || has_table_privilege('service_role', 'public.job_card', 'UPDATE')::text`,
          ),
        ).toBe('false,true,true');
      } finally {
        applySqlFile(cid, target.database, UP21);
        applySqlFile(cid, target.database, UP22);
        await psql(cid, target.database, `delete from auth.users where id = '${userId}'`);
      }
    }
  }, 60_000);
});
