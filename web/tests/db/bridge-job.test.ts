import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/** 真库。无本机 URL 时 gate() 跳过。租约列是 claim_expires_at。只改它和 created_at，不 sleep。清理只删 t37-04- 前缀。 */
const PREFIX = 't37-04-';
const COLS =
  'id,idempotency_key,kind,status,payload_redacted,result,error,claimed_by,claim_expires_at,attempts,created_at,expires_at';
const opened = gate();
const ours = new Set<string>();
let oldestMs = Date.parse('1970-01-01T00:00:00.000Z');

type Job = {
  id: string;
  idempotency_key: string;
  kind: string;
  status: string;
  payload_redacted: unknown;
  result: unknown;
  error: string | null;
  claimed_by: string | null;
  claim_expires_at: string | null;
  attempts: number;
  created_at: string;
  expires_at: string;
};
type Snap = Pick<Job, 'id' | 'status' | 'attempts' | 'claimed_by' | 'claim_expires_at' | 'error'>;
type Write = { error: { code?: string } | null; data: unknown };
type Done = {
  p_id: string;
  worker: string;
  ok: boolean;
  p_result: unknown;
  p_error: string | null;
};

function asJob(data: unknown): Job | null {
  if (data == null) return null;
  const raw = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!raw || typeof raw.id !== 'string' || raw.id.length === 0) return null;
  const attempts = typeof raw.attempts === 'number' ? raw.attempts : Number(raw.attempts);
  return { ...(raw as unknown as Job), attempts };
}
function mustJob(data: unknown, code: string | undefined, what: string): Job {
  const job = asJob(data);
  if (!job) throw new Error(`${what} ${code ?? 'missing'}`);
  return job;
}
function workerName(): string {
  return `t37-${crypto.randomUUID()}`;
}
function noLeak(data: unknown): boolean {
  if (data == null) return true;
  const rows = Array.isArray(data) ? data : [data];
  return rows.every((row) => {
    if (!row || typeof row !== 'object' || !('id' in row)) return true;
    const id = (row as { id?: unknown }).id;
    return typeof id !== 'string' || id.length === 0;
  });
}
async function sweep(admin: SupabaseClient) {
  const res = await admin.from('bridge_job').delete().like('idempotency_key', `${PREFIX}%`);
  if (res.error) throw new Error(`sweep ${res.error.code ?? 'failed'}`);
  ours.clear();
}
async function enqueue(admin: SupabaseClient, payload: unknown = { text: 'hello' }): Promise<Job> {
  const res = await admin
    .from('bridge_job')
    .insert({
      idempotency_key: `${PREFIX}${crypto.randomUUID()}`,
      kind: 'jobprep',
      payload_redacted: payload,
      status: 'queued',
    })
    .select(COLS)
    .single();
  const job = mustJob(res.data, res.error?.code, 'enqueue');
  ours.add(job.id);
  return job;
}
async function readJob(admin: SupabaseClient, id: string): Promise<Job> {
  const res = await admin.from('bridge_job').select(COLS).eq('id', id).single();
  return mustJob(res.data, res.error?.code, 'read');
}
async function prefer(admin: SupabaseClient, id: string) {
  oldestMs -= 1;
  const res = await admin
    .from('bridge_job')
    .update({ created_at: new Date(oldestMs).toISOString() })
    .eq('id', id);
  if (res.error) throw new Error(`created_at ${res.error.code ?? 'failed'}`);
}
async function expireLease(admin: SupabaseClient, id: string) {
  const past = new Date(Date.now() - 5_000).toISOString();
  const res = await admin.from('bridge_job').update({ claim_expires_at: past }).eq('id', id);
  if (res.error) throw new Error(`claim_expires_at ${res.error.code ?? 'failed'}`);
}
async function snaps(admin: SupabaseClient): Promise<Map<string, Snap>> {
  const res = await admin
    .from('bridge_job')
    .select('id,status,attempts,claimed_by,claim_expires_at,error');
  if (res.error) throw new Error(`snap ${res.error.code ?? 'failed'}`);
  return new Map(((res.data ?? []) as Snap[]).map((row) => [row.id, row]));
}
async function restoreForeign(admin: SupabaseClient, job: Job | null, before: Map<string, Snap>) {
  if (!job || ours.has(job.id)) return;
  const prev = before.get(job.id);
  if (!prev) return;
  const res = await admin
    .from('bridge_job')
    .update({
      status: prev.status,
      attempts: prev.attempts,
      claimed_by: prev.claimed_by,
      claim_expires_at: prev.claim_expires_at,
      error: prev.error,
    })
    .eq('id', job.id)
    .eq('claimed_by', job.claimed_by ?? '');
  if (res.error) throw new Error(`restore ${res.error.code ?? 'failed'}`);
}
async function claim(admin: SupabaseClient, worker: string): Promise<Job | null> {
  const res = await admin.rpc('bridge_claim', { worker, lease_seconds: 120, max_attempts: 3 });
  if (res.error) throw new Error(`bridge_claim ${res.error.code ?? 'failed'}`);
  return asJob(res.data);
}
async function claimPrefer(admin: SupabaseClient, id: string, worker: string): Promise<Job | null> {
  const before = await snaps(admin);
  const job = await claim(admin, worker);
  if (job && job.id !== id) {
    await restoreForeign(admin, job, before);
    return null;
  }
  return job;
}
async function complete(admin: SupabaseClient, args: Done): Promise<Job | null> {
  const res = await admin.rpc('bridge_complete', args);
  if (res.error) throw new Error(`bridge_complete ${res.error.code ?? 'failed'}`);
  return asJob(res.data);
}
function finish(
  id: string,
  worker: string,
  ok: boolean,
  error: string | null,
  result: unknown,
): Done {
  return { p_id: id, worker, ok, p_result: result, p_error: error };
}
async function cancel(admin: SupabaseClient, id: string) {
  const res = await admin
    .from('bridge_job')
    .update({ status: 'cancelled', claimed_by: null, claim_expires_at: null })
    .eq('id', id)
    .in('status', ['queued', 'running']);
  if (res.error) throw new Error(`cancel ${res.error.code ?? 'failed'}`);
}
function expectLease(job: Job, started: number, finished: number) {
  const delta = Date.parse(job.claim_expires_at ?? '') - (started + finished) / 2;
  expect(delta).toBeGreaterThan(60_000);
  expect(delta).toBeLessThan(180_000);
}
async function expectDenied(actor: SupabaseClient, admin: SupabaseClient, id: string) {
  const intruder = workerName();
  const before = await snaps(admin);
  const key = `${PREFIX}${crypto.randomUUID()}`;
  const ops: Array<[string, Write]> = [
    ['select', await actor.from('bridge_job').select('id').eq('id', id)],
    [
      'update',
      await actor.from('bridge_job').update({ error: 'stolen' }).eq('id', id).select('id'),
    ],
    ['delete', await actor.from('bridge_job').delete().eq('id', id).select('id')],
    [
      'insert',
      await actor
        .from('bridge_job')
        .insert({ idempotency_key: key, kind: 'organize', payload_redacted: { text: 'x' } })
        .select('id'),
    ],
    [
      'claim',
      await actor.rpc('bridge_claim', { worker: intruder, lease_seconds: 120, max_attempts: 3 }),
    ],
    [
      'complete',
      await actor.rpc('bridge_complete', finish(id, intruder, true, null, { text: 'x' })),
    ],
    ['purge', await actor.rpc('bridge_purge', {})],
  ];
  for (const [label, res] of ops) {
    expect(res.error?.code, label).toBe('42501');
    expect(noLeak(res.data), label).toBe(true);
  }
  const claimed = asJob(ops[4]?.[1].data);
  if (claimed?.claimed_by === intruder) await restoreForeign(admin, claimed, before);
  const leaked = await admin
    .from('bridge_job')
    .select('id')
    .eq('idempotency_key', key)
    .maybeSingle();
  expect(leaked.error).toBeNull();
  expect(leaked.data).toBeNull();
}

describe('bridge_job 真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(async () => {
    server.close();
    await sweep(serviceClient(db));
  });
  async function run(body: (admin: SupabaseClient) => Promise<void>) {
    const admin = serviceClient(db);
    try {
      await body(admin);
    } finally {
      await sweep(admin);
    }
  }

  it('enqueue 后 claim 为 running，attempts=1，租约约 120 秒', async () => {
    await run(async (admin) => {
      const worker = workerName();
      const row = await enqueue(admin, { text: 'body' });
      expect(row).toMatchObject({
        status: 'queued',
        attempts: 0,
        claimed_by: null,
        claim_expires_at: null,
        result: null,
        error: null,
      });
      await prefer(admin, row.id);
      const started = Date.now();
      const claimed = await claimPrefer(admin, row.id, worker);
      const finished = Date.now();
      if (!claimed) throw new Error('claim missing');
      expect(claimed).toMatchObject({
        id: row.id,
        status: 'running',
        attempts: 1,
        claimed_by: worker,
        payload_redacted: { text: 'body' },
        result: null,
        error: null,
      });
      expectLease(claimed, started, finished);
      expect((await readJob(admin, row.id)).claim_expires_at).toBe(claimed.claim_expires_at);
    });
  }, 30_000);

  it('两个 worker 并发 claim 只有一个拿到', async () => {
    await run(async (admin) => {
      const w1 = workerName();
      const w2 = workerName();
      const row = await enqueue(admin);
      await prefer(admin, row.id);
      const before = await snaps(admin);
      const [a, b] = await Promise.all([claim(admin, w1), claim(admin, w2)]);
      await restoreForeign(admin, a, before);
      await restoreForeign(admin, b, before);
      const hits = [a, b].filter((job) => job?.id === row.id);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ status: 'running', attempts: 1 });
      expect([w1, w2]).toContain(hits[0]?.claimed_by);
      expect(await readJob(admin, row.id)).toMatchObject({
        status: 'running',
        attempts: 1,
        claimed_by: hits[0]?.claimed_by,
      });
    });
  }, 30_000);

  it('租约过期后可再领，attempts 递增，第 3 次后不再出现', async () => {
    await run(async (admin) => {
      const worker = workerName();
      const row = await enqueue(admin);
      await prefer(admin, row.id);
      expect(await claimPrefer(admin, row.id, worker)).toMatchObject({
        id: row.id,
        attempts: 1,
        status: 'running',
      });
      expect(await claimPrefer(admin, row.id, workerName())).toBeNull();
      expect(await readJob(admin, row.id)).toMatchObject({ attempts: 1, claimed_by: worker });
      await expireLease(admin, row.id);
      expect(await claimPrefer(admin, row.id, worker)).toMatchObject({
        id: row.id,
        attempts: 2,
        status: 'running',
      });
      await expireLease(admin, row.id);
      expect(await claimPrefer(admin, row.id, worker)).toMatchObject({
        id: row.id,
        attempts: 3,
        status: 'running',
      });
      expect(await readJob(admin, row.id)).toMatchObject({ status: 'running', error: null });
      await expireLease(admin, row.id);
      expect(await claimPrefer(admin, row.id, worker)).toBeNull();
      expect(await readJob(admin, row.id)).toMatchObject({
        status: 'failed',
        error: 'max_attempts',
        attempts: 3,
      });
    });
  }, 30_000);

  it('complete 时 worker 不符或租约已过被拒', async () => {
    await run(async (admin) => {
      const owner = workerName();
      const row = await enqueue(admin, { text: 'keep' });
      await prefer(admin, row.id);
      if (!(await claimPrefer(admin, row.id, owner))) throw new Error('claim missing');
      const before = await readJob(admin, row.id);
      expect(
        await complete(admin, finish(row.id, workerName(), true, null, { answer: 'no' })),
      ).toBeNull();
      expect(await readJob(admin, row.id)).toEqual(before);
      await expireLease(admin, row.id);
      const parked = await readJob(admin, row.id);
      expect(await complete(admin, finish(row.id, owner, true, null, { answer: 'no' }))).toBeNull();
      const after = await readJob(admin, row.id);
      expect(after).toMatchObject({
        status: 'running',
        result: null,
        error: null,
        claimed_by: owner,
        attempts: 1,
        payload_redacted: { text: 'keep' },
      });
      expect(after.claim_expires_at).toBe(parked.claim_expires_at);
    });
  }, 30_000);

  it('成功与失败写入 status、result、error', async () => {
    await run(async (admin) => {
      const worker = workerName();
      const okRow = await enqueue(admin, { text: 'ok-body' });
      await prefer(admin, okRow.id);
      if (!(await claimPrefer(admin, okRow.id, worker))) throw new Error('claim missing');
      expect(
        await complete(admin, finish(okRow.id, worker, true, null, { answer: 'yes' })),
      ).toMatchObject({
        id: okRow.id,
        status: 'succeeded',
        result: { answer: 'yes' },
        error: null,
        attempts: 1,
        claimed_by: worker,
        payload_redacted: { text: 'ok-body' },
      });
      const retry = await enqueue(admin, { text: 'retry-body' });
      await prefer(admin, retry.id);
      if (!(await claimPrefer(admin, retry.id, worker))) throw new Error('claim missing');
      expect(
        await complete(admin, finish(retry.id, worker, false, 'worker_failed', { answer: 'drop' })),
      ).toMatchObject({
        status: 'queued',
        result: null,
        error: 'worker_failed',
        claimed_by: null,
        claim_expires_at: null,
        attempts: 1,
        payload_redacted: { text: 'retry-body' },
      });
      await cancel(admin, retry.id);
      const capped = await enqueue(admin, { text: 'cap-body' });
      await prefer(admin, capped.id);
      for (let n = 1; n <= 3; n += 1) {
        if (n > 1) await expireLease(admin, capped.id);
        expect(await claimPrefer(admin, capped.id, worker)).toMatchObject({ attempts: n });
      }
      expect(
        await complete(admin, finish(capped.id, worker, false, 'gave_up', { answer: 'drop' })),
      ).toMatchObject({
        status: 'failed',
        result: null,
        error: 'gave_up',
        attempts: 3,
        claimed_by: worker,
        payload_redacted: { text: 'cap-body' },
      });
    });
  }, 30_000);

  it('cancel 后不可领取', async () => {
    await run(async (admin) => {
      const row = await enqueue(admin, { text: 'gone' });
      await prefer(admin, row.id);
      await cancel(admin, row.id);
      expect(await claimPrefer(admin, row.id, workerName())).toBeNull();
      expect(await readJob(admin, row.id)).toMatchObject({
        status: 'cancelled',
        claimed_by: null,
        claim_expires_at: null,
        attempts: 0,
        payload_redacted: { text: 'gone' },
      });
    });
  }, 30_000);

  it('bridge_purge 清 24 小时前正文', async () => {
    await run(async (admin) => {
      const old = await enqueue(admin, { text: 'old-body' });
      const young = await enqueue(admin, { text: 'young-body' });
      const stamped = await admin
        .from('bridge_job')
        .update({ result: { text: 'old-result' }, created_at: '2000-01-01T00:00:00.000Z' })
        .eq('id', old.id)
        .select(COLS)
        .single();
      const aged = mustJob(stamped.data, stamped.error?.code, 'stamp');
      const purged = await admin.rpc('bridge_purge', {});
      if (purged.error) throw new Error(`bridge_purge ${purged.error.code ?? 'failed'}`);
      const count = typeof purged.data === 'number' ? purged.data : Number(purged.data);
      expect(Number.isInteger(count)).toBe(true);
      expect(count).toBeGreaterThanOrEqual(1);
      const cleared = await readJob(admin, old.id);
      expect(cleared.payload_redacted).toBeNull();
      expect(cleared.result).toBeNull();
      expect(cleared).toMatchObject({ id: old.id, status: 'queued', attempts: 0, error: null });
      expect(Date.parse(cleared.created_at)).toBe(Date.parse(aged.created_at));
      expect(await readJob(admin, young.id)).toMatchObject({
        payload_redacted: { text: 'young-body' },
        result: null,
        status: 'queued',
      });
    });
  }, 30_000);

  it('anon 与普通登录用户对 bridge_job 读写被拒', async () => {
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'bridge-rls');
    try {
      const row = await enqueue(admin, { text: 'secret' });
      const anon = createClient(db.url, db.anon, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      await expectDenied(anon, admin, row.id);
      await expectDenied(user.client, admin, row.id);
      expect(await readJob(admin, row.id)).toMatchObject({
        status: 'queued',
        error: null,
        result: null,
        attempts: 0,
        claimed_by: null,
        payload_redacted: { text: 'secret' },
      });
    } finally {
      await sweep(admin);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 30_000);
});
