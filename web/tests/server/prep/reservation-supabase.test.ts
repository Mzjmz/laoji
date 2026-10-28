import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { PrepCardDb, deleteJobCard, setPrepCardDb } from '@/server/prep/cards';
import { MemoryPrepReservationRepo, admitPrepGenerate, setPrepReservations, type PrepReservation } from '@/server/prep/pipeline';
import { clearPrepReservations, openPrepReservation, releaseExpiredPrepReservation, settlePrepReservation } from '@/server/prep/reservation';
import { clearRetryLedger, retryJobCard } from '@/server/prep/retry';
import { memCtx } from '../kb/helpers';
import {
  SupabasePrepReservationRepo,
  type PrepReservationRepo,
} from '@/server/prep/reservation-supabase';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DAY = '2026-10-28';
const TOKEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_TOKEN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW = '2026-10-28T02:00:00.000Z';
const OPEN = '2026-10-28T02:15:00.000Z';

type Stored = PrepReservation & { lease_token?: string; expires_at?: string };

function accepted(over: Partial<Stored> = {}): PrepReservation {
  const kind = over.kind ?? 'jobprep_daily';
  const job_card_id = over.job_card_id === undefined ? CARD : over.job_card_id;
  const task_id = over.task_id ?? 't1';
  const row: Stored = {
    id: crypto.randomUUID(),
    user_id: USER,
    job_card_id,
    kind,
    task_id,
    idem_key: `${kind}:${job_card_id ?? '-'}:${task_id}`,
    status: 'reserved',
    phase: 'running',
    quota_date: DAY,
    release_reason: null,
    lease_token: TOKEN,
    expires_at: OPEN,
    ...over,
  };
  return row;
}

/** 索引冲突交给 MemoryPrepReservationRepo。围栏按同一谓词补在行上。 */
class MemoryLeaseRepo extends MemoryPrepReservationRepo implements PrepReservationRepo {
  readReserved(userId: string, kind: PrepReservation['kind'], jobCardId: string) {
    const row = this.findActive(kind, jobCardId);
    return row?.user_id === userId ? row : null;
  }
  private open(userId: string, id: string, token: string, now: string): Stored | null {
    const row = this.rows.find((item) => item.id === id) as Stored | undefined;
    if (!row || row.user_id !== userId || row.status !== 'reserved') return null;
    if (row.lease_token !== token || !row.expires_at || !(row.expires_at > now)) return null;
    return row;
  }
  settle(userId: string, id: string, token: string, now: string) {
    const row = this.open(userId, id, token, now);
    if (!row) return false;
    row.status = 'settled';
    row.release_reason = null;
    return true;
  }
  release(
    userId: string,
    id: string,
    token: string,
    reason: NonNullable<PrepReservation['release_reason']>,
    now: string,
  ) {
    const row = this.open(userId, id, token, now);
    if (!row) return false;
    row.status = 'released';
    row.release_reason = reason;
    return true;
  }
  discard(userId: string, id: string, token: string, now: string) {
    return this.open(userId, id, token, now) == null;
  }
}

function quotaClient(): SupabaseClient {
  const rows: Stored[] = [];
  const conflict = (index: string) => ({
    data: null,
    error: { code: '23505', message: `duplicate key value violates unique constraint "${index}"` },
    list: [] as Stored[],
  });
  return {
    from(table: string) {
      if (table !== 'quota_reservation') throw new Error(`unexpected table ${table}`);
      const filters: { op: 'eq' | 'gt' | 'lte'; key: string; value: unknown }[] = [];
      let action = 'select';
      let payload: Stored | null = null;
      const match = (row: Stored) =>
        filters.every((filter) => {
          const value = row[filter.key as keyof Stored];
          if (filter.op === 'eq') return value === filter.value;
          const text = String(value);
          return filter.op === 'gt' ? text > String(filter.value) : text <= String(filter.value);
        });
      const run = () => {
        if (action === 'insert' && payload) {
          const row = { ...payload };
          if (rows.some((item) => item.idem_key === row.idem_key)) {
            return conflict('quota_reservation_idem_key_key');
          }
          const active =
            row.status === 'reserved' &&
            row.job_card_id != null &&
            rows.some(
              (item) =>
                item.status === 'reserved' &&
                item.kind === row.kind &&
                item.job_card_id === row.job_card_id,
            );
          if (active) return conflict('quota_reservation_active_uq');
          rows.push(row);
          return { data: row, error: null, list: [row] };
        }
        const hit = rows.filter(match);
        if (action === 'update' && payload) for (const row of hit) Object.assign(row, payload);
        return { data: hit[0] ?? null, error: null, list: hit };
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert: (body: Stored) => ((action = 'insert'), (payload = body), api),
        update: (body: Stored) => ((action = 'update'), (payload = body), api),
        delete: () => api,
        eq: (key: string, value: unknown) => (filters.push({ op: 'eq', key, value }), api),
        gt: (key: string, value: unknown) => (filters.push({ op: 'gt', key, value }), api),
        lte: (key: string, value: unknown) => (filters.push({ op: 'lte', key, value }), api),
        maybeSingle: () => Promise.resolve(run()),
        single: () => {
          const result = run();
          return Promise.resolve(
            result.error || result.data == null
              ? { data: null, error: result.error ?? { code: 'PGRST116' } }
              : { data: result.data, error: null },
          );
        },
        then: (ok: (value: unknown) => unknown) =>
          Promise.resolve(run()).then((result) =>
            ok({ data: result.error ? null : result.list, error: result.error }),
          ),
      };
      return api;
    },
  } as unknown as SupabaseClient;
}

function make(kind: 'memory' | 'supabase'): PrepReservationRepo {
  return kind === 'supabase'
    ? new SupabasePrepReservationRepo(quotaClient())
    : new MemoryLeaseRepo();
}

const run = <T>(fn: () => T | Promise<T>) => Promise.resolve().then(fn);

describe.each(['memory', 'supabase'] as const)('PrepReservationRepo %s', (kind) => {
  it('AC-09-49 同卡第二次受理触发 active_uq，lease 不符 settle 为 false，跨用户读不到', async () => {
    const repo = make(kind);
    const first = accepted();
    await repo.insert(first);
    expect(await repo.readReserved(USER, 'jobprep_daily', CARD)).toMatchObject({ id: first.id });
    expect(await repo.readReserved(OTHER, 'jobprep_daily', CARD)).toBeNull();
    expect(await repo.tally(OTHER, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 0 });
    await expect(run(() => repo.insert(accepted({ task_id: 't2' })))).rejects.toMatchObject({
      name: 'PrepIndexConflict',
      index: 'quota_reservation_active_uq',
      code: '23505',
    });
    await expect(
      run(() => repo.insert({ ...first, id: crypto.randomUUID() })),
    ).rejects.toMatchObject({
      index: 'quota_reservation_idem_key_key',
    });
    expect(await repo.settle(OTHER, first.id, TOKEN, NOW)).toBe(false);
    expect(await repo.settle(USER, first.id, OTHER_TOKEN, NOW)).toBe(false);
    expect(await repo.settle(USER, first.id, TOKEN, OPEN)).toBe(false);
    expect(await repo.release(USER, first.id, OTHER_TOKEN, 'failed', NOW)).toBe(false);
    expect(await repo.discard(USER, first.id, OTHER_TOKEN, NOW)).toBe(true);
    expect(await repo.discard(USER, first.id, TOKEN, NOW)).toBe(false);
    expect(await repo.readReserved(USER, 'jobprep_daily', CARD)).toMatchObject({
      status: 'reserved',
    });
    expect(await repo.settle(USER, first.id, TOKEN, NOW)).toBe(true);
    expect(await repo.settle(USER, first.id, TOKEN, NOW)).toBe(false);
    expect(await repo.discard(USER, first.id, TOKEN, NOW)).toBe(true);
    expect(await repo.findByIdem(first.idem_key)).toMatchObject({ status: 'settled' });
    expect(await repo.tally(USER, DAY, 'jobprep_daily')).toEqual({ used: 1, reserved: 0 });
    const held = accepted({ task_id: 'rel' });
    await repo.insert(held);
    expect(await repo.release(USER, held.id, TOKEN, 'step1_failed', NOW)).toBe(true);
    expect((await repo.findByIdem(held.idem_key))?.release_reason).toBe('step1_failed');
  });
});

const PREP_REPO_WAS = process.env.PREP_REPO;
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const admitBase = { userId: USER, jobCardId: CARD, kind: 'jobprep_daily' as const, quotaDate: DAY, limit: 10 };

afterEach(() => {
  if (PREP_REPO_WAS === undefined) delete process.env.PREP_REPO;
  else process.env.PREP_REPO = PREP_REPO_WAS;
  setPrepReservations(null);
  setPrepCardDb(null);
  clearPrepReservations();
  clearRetryLedger();
});
function pair(mode: 'memory' | 'supabase') {
  if (mode === 'supabase') process.env.PREP_REPO = 'supabase';
  else delete process.env.PREP_REPO;
  if (mode === 'memory') { const book = new MemoryPrepReservationRepo(); return { a: book, b: book }; }
  const client = quotaClient();
  const a = new SupabasePrepReservationRepo(client);
  setPrepReservations(a);
  return { a, b: new SupabasePrepReservationRepo(client) };
}

describe.each(['memory', 'supabase'] as const)('Q28-07 %s', (mode) => {
  it('AC-09-51 两个实例并发受理同一张卡，恰好一边 409 TASK_IN_PROGRESS', async () => {
    const { a, b } = pair(mode);
    const settled = await Promise.allSettled([
      admitPrepGenerate(a, { ...admitBase, taskId: 'a' }),
      admitPrepGenerate(b, { ...admitBase, taskId: 'b' }),
    ]);
    expect(settled.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const denied = settled.find((item) => item.status === 'rejected');
    expect(denied?.status === 'rejected' && denied.reason).toMatchObject({ code: 'TASK_IN_PROGRESS', status: 409 });
    expect(await a.tally(USER, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
  });
  it('FU-Q1212 第二次受理是 409，awaiting_retry 重新生成不是 409', async () => {
    const { a } = pair(mode);
    await admitPrepGenerate(a, { ...admitBase, taskId: 't1' });
    await expect(admitPrepGenerate(a, { ...admitBase, taskId: 't2' })).rejects.toMatchObject({
      code: 'TASK_IN_PROGRESS', status: 409,
    });
    if (a instanceof MemoryPrepReservationRepo) {
      const active = a.findActive('jobprep_daily', CARD);
      if (active) active.phase = 'awaiting_retry';
      expect((await admitPrepGenerate(a, { ...admitBase, taskId: 'new' })).regenerated).toBe(true);
      expect(await a.tally(USER, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 1 });
      return;
    }
    const held = accepted({ phase: 'awaiting_retry', task_id: 'old', job_card_id: OTHER_TOKEN });
    await a.insert(held);
    const again = await admitPrepGenerate(a, { ...admitBase, jobCardId: held.job_card_id!, taskId: 'new' });
    expect(again.regenerated).toBe(true);
    expect(await a.tally(USER, DAY, 'jobprep_daily')).toEqual({ used: 0, reserved: 2 });
  });
  it('AC-09-49 并发结算与过期清理恰有一边成功', async () => {
    const { a } = pair(mode);
    const exp = Date.parse(OPEN);
    if (mode === 'supabase') await a.insert(accepted());
    else openPrepReservation({ jobCardId: CARD, userId: USER, acceptedAt: new Date(NOW), leaseToken: TOKEN, expiresAt: OPEN });
    let hits = 0;
    const bump = async () => { hits += 1; };
    const [settled, cleaned] = await Promise.all([
      settlePrepReservation(CARD, TOKEN, exp - 1, bump),
      releaseExpiredPrepReservation(CARD, exp, bump),
    ]);
    expect(Number(settled) + Number(cleaned)).toBe(1);
    expect(hits).toBe(1);
  });
});
it('跨实例删卡释放未结算预留，GET /quota 的 jobprep remaining 恢复', async () => {
  process.env.PREP_REPO = 'supabase';
  const repo = new SupabasePrepReservationRepo(quotaClient());
  setPrepReservations(repo);
  const ctx = memCtx();
  const db = new PrepCardDb();
  const card = await db.repo.create({ user_id: USER, title: '跨实例', jd_text: JD });
  await holdQuota(ctx, 'jobprep_daily');
  await repo.insert(accepted({ job_card_id: card.id }));
  const jobprep = async () => (await getQuota(ctx)).items.find((item) => item.key === 'jobprep_daily');
  expect(await jobprep()).toMatchObject({ used: 0, reserved: 1, remaining: 9 });
  await deleteJobCard(ctx, db, card.id);
  expect(await jobprep()).toMatchObject({ used: 0, reserved: 0, remaining: 10 });
  expect(await repo.readReserved(USER, 'jobprep_daily', card.id)).toBeNull();
});
it('PREP_REPO=supabase 时重试在途看共享行的 phase，不看进程内 Set', async () => {
  process.env.PREP_REPO = 'supabase';
  clearRetryLedger();
  const repo = new SupabasePrepReservationRepo(quotaClient());
  setPrepReservations(repo);
  const db = new PrepCardDb();
  const card = await db.repo.create({ user_id: USER, title: '重试', jd_text: JD });
  await db.repo.applyBreakdown(USER, card.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' }, breakdown_json: { summary: '拆' },
  });
  await db.repo.applyMatch(USER, card.id, {
    step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' }, match_json: null, last_error: 'prep.failed',
  });
  await repo.insert(accepted({ job_card_id: card.id, phase: 'running' }));
  await expect(retryJobCard(memCtx(), card.id, { repo: db.repo })).rejects.toMatchObject({
    code: 'TASK_IN_PROGRESS', status: 409,
  });
});
