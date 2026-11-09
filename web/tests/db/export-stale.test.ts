import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { sweepStaleExports, type ExportCleanupDeps } from '@/server/export/cleanup';
import { EXPORT_STALE_MS, getExport } from '@/server/export/service';
import { supabaseExportPorts } from '@/server/export/supabase';
import type { Ctx } from '@/server/kb/context';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/**
 * 真库：超时 export_job 的条件更新，以及过期的 export_daily 预留。
 * gate() 非本机则整组跳过。本机 API 是 55321，背后的库是 55322。
 * 不跑迁移。时间用改列，不睡眠。只删本次用户，并按 id 证明行已消失。
 * EXPORT_STALE_MS 用 service.ts 的导出。清扫只更新本次插入的 id。
 */
const opened = gate();
const PAST = '2000-01-01T00:00:00.000Z';
const MINUTE_MS = 60 * 1000;
const STALE_AGE_MS = 25 * MINUTE_MS;
const JOB_COLS =
  'id,user_id,scope,status,storage_path,file_key,error,started_at,finished_at,expires_at,created_at';

type Admin = SupabaseClient;
type Usage = { used: number; reserved: number };

function boom(error: { code?: string } | null, op: string): never {
  throw new Error(`${op} ${error?.code ?? 'failed'}`);
}
function num(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value)))
    return Number(value);
  throw new Error('number');
}
function rowOf(data: unknown): Record<string, unknown> | null {
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object') return null;
  return raw as Record<string, unknown>;
}
function rpcInt(data: unknown): number {
  if (typeof data === 'number' || typeof data === 'string') return num(data);
  if (Array.isArray(data)) return rpcInt(data[0]);
  const body = rowOf(data);
  return num(body ? Object.values(body)[0] : data);
}
function dayText(value: unknown): string {
  const text = typeof value === 'string' ? value.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('quota date');
  return text;
}
function ctxFor(userId: string, now: Date): Ctx {
  return {
    repo: new MemoryRepo(),
    clock: { now: () => new Date(now.getTime()) },
    userId,
    embedder: { model: 't38', embed: async () => [] },
    llm: {
      chat: async () => {
        throw new Error('no llm');
      },
      async *stream() {
        throw new Error('no llm');
      },
    },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  };
}

async function insertGenerating(admin: Admin, userId: string, startedAt: string): Promise<string> {
  const id = crypto.randomUUID();
  const inserted = await admin
    .from('export_job')
    .insert({
      id,
      user_id: userId,
      scope: 'all',
      space_id: null,
      status: 'generating',
      started_at: startedAt,
    })
    .select('id')
    .single();
  if (inserted.error || inserted.data?.id !== id) boom(inserted.error, 'insert export_job');
  return id;
}
async function jobOf(admin: Admin, id: string) {
  const read = await admin.from('export_job').select(JOB_COLS).eq('id', id).single();
  if (read.error || !read.data) boom(read.error, 'export_job');
  return read.data;
}
async function usage(admin: Admin, userId: string, day: string): Promise<Usage> {
  const read = await admin
    .from('quota_usage')
    .select('used,reserved')
    .eq('user_id', userId)
    .eq('key', 'export_daily')
    .eq('date', day)
    .maybeSingle();
  if (read.error) boom(read.error, 'usage');
  if (!read.data) return { used: 0, reserved: 0 };
  return { used: num(read.data.used), reserved: num(read.data.reserved) };
}
async function reserveExport(admin: Admin, userId: string) {
  const result = await admin.rpc('quota_reserve', {
    p_user: userId,
    p_kind: 'export_daily',
    p_job_card: null,
    p_task: crypto.randomUUID(),
  });
  if (result.error) boom(result.error, 'quota_reserve');
  const id = typeof rowOf(result.data)?.id === 'string' ? String(rowOf(result.data)?.id) : '';
  if (!id) throw new Error('quota_reserve missing');
  const got = await admin
    .from('quota_reservation')
    .select('quota_date,status')
    .eq('id', id)
    .single();
  if (got.error || !got.data) boom(got.error, 'reservation');
  return { id, day: dayText(got.data.quota_date), status: String(got.data.status) };
}
async function releaseExpired(admin: Admin): Promise<number> {
  const result = await admin.rpc('quota_release_expired');
  if (result.error) boom(result.error, 'quota_release_expired');
  return rpcInt(result.data);
}
async function reservation(admin: Admin, id: string) {
  const read = await admin
    .from('quota_reservation')
    .select('status,release_reason,released_at,settled_at')
    .eq('id', id)
    .single();
  if (read.error || !read.data) boom(read.error, 'reservation');
  return read.data;
}

/**
 * 与 daily.ts 的 failStale 同一条件：queued 比 created_at，generating 比 started_at。
 * 只带本次 id，避免改到共享库里别人的超时行。
 */
async function failOwn(
  admin: Admin,
  own: readonly string[],
  status: 'queued' | 'generating',
  column: 'created_at' | 'started_at',
  cutoffIso: string,
  finishedAt: string,
  limit: number,
): Promise<number> {
  if (limit <= 0 || own.length === 0) return 0;
  const picked = await admin
    .from('export_job')
    .select('id')
    .in('id', [...own])
    .eq('status', status)
    .lt(column, cutoffIso)
    .order(column, { ascending: true })
    .order('id', { ascending: true })
    .limit(limit);
  if (picked.error) boom(picked.error, 'failStale');
  const ids = (picked.data ?? []).map((row) => String(row.id));
  if (ids.length === 0) return 0;
  const updated = await admin
    .from('export_job')
    .update({ status: 'failed', error: 'export_failed', finished_at: finishedAt })
    .in('id', ids)
    .eq('status', status)
    .lt(column, cutoffIso)
    .select('id');
  if (updated.error) boom(updated.error, 'failStale');
  return Array.isArray(updated.data) ? updated.data.length : 0;
}
function sweepDeps(
  admin: Admin,
  own: readonly string[],
  seen: { cutoffs: string[]; limits: number[] },
): ExportCleanupDeps {
  return {
    repo: {
      async findExpired() {
        return [];
      },
      async markFileDeleted() {
        throw new Error('not used');
      },
      async failStale(cutoffIso, limit) {
        seen.cutoffs.push(cutoffIso);
        seen.limits.push(limit);
        const finishedAt = new Date().toISOString();
        const queued = await failOwn(
          admin,
          own,
          'queued',
          'created_at',
          cutoffIso,
          finishedAt,
          limit,
        );
        const generating = await failOwn(
          admin,
          own,
          'generating',
          'started_at',
          cutoffIso,
          finishedAt,
          limit - queued,
        );
        return queued + generating;
      },
    },
    storage: {
      async remove() {
        throw new Error('not used');
      },
    },
  };
}

describe('导出超时与过期预留真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('过期预留只减一次 reserved，超时 generating 被 getExport 与清扫写成 failed，再次运行影响 0 行，succeeded 保持不变', async () => {
    if (new URL(db.url).port !== '55321') throw new Error('refuse port');
    expect(STALE_AGE_MS).toBeGreaterThan(EXPORT_STALE_MS);
    const admin = serviceClient(db);
    const user = await signIn(db, admin, 'stale');
    const jobs: string[] = [];
    let reservationId = '';
    try {
      const now = new Date();
      const startedAt = new Date(now.getTime() - STALE_AGE_MS).toISOString();
      const cutoff = new Date(now.getTime() - EXPORT_STALE_MS).toISOString();
      expect(Date.parse(startedAt)).toBeLessThan(Date.parse(cutoff));
      const byGet = await insertGenerating(admin, user.id, startedAt);
      const bySweep = await insertGenerating(admin, user.id, startedAt);
      const kept = await insertGenerating(admin, user.id, startedAt);
      jobs.push(byGet, bySweep, kept);
      const sealed = await admin
        .from('export_job')
        .update({
          status: 'succeeded',
          error: null,
          finished_at: now.toISOString(),
          expires_at: new Date(now.getTime() + 24 * 60 * MINUTE_MS).toISOString(),
        })
        .eq('id', kept)
        .eq('user_id', user.id)
        .eq('status', 'generating')
        .select('id');
      if (sealed.error || sealed.data?.length !== 1) boom(sealed.error, 'succeed');

      const hold = await reserveExport(admin, user.id);
      reservationId = hold.id;
      expect(hold.status).toBe('reserved');
      expect(await usage(admin, user.id, hold.day)).toEqual({ used: 0, reserved: 1 });
      const expired = await admin
        .from('quota_reservation')
        .update({ expires_at: PAST })
        .eq('id', hold.id)
        .eq('user_id', user.id)
        .select('expires_at');
      if (expired.error || expired.data?.length !== 1) boom(expired.error, 'expire');
      expect(Date.parse(String(expired.data?.[0]?.expires_at))).toBeLessThan(now.getTime());
      await releaseExpired(admin);
      const released = await reservation(admin, hold.id);
      expect(released).toMatchObject({ status: 'released', release_reason: 'expired' });
      expect(released.released_at).toBeTruthy();
      expect(released.settled_at).toBeNull();
      expect(await usage(admin, user.id, hold.day)).toEqual({ used: 0, reserved: 0 });
      await releaseExpired(admin);
      expect(await reservation(admin, hold.id)).toEqual(released);
      expect(await usage(admin, user.id, hold.day)).toEqual({ used: 0, reserved: 0 });

      const ports = supabaseExportPorts(admin);
      const ctx = ctxFor(user.id, now);
      expect(await getExport(ctx, byGet, ports)).toMatchObject({
        id: byGet,
        status: 'failed',
        download_url: null,
      });
      const failedGet = await jobOf(admin, byGet);
      expect(failedGet).toMatchObject({ status: 'failed', error: 'export_failed' });
      expect(Date.parse(String(failedGet.started_at))).toBe(Date.parse(startedAt));
      expect(Date.parse(String(failedGet.finished_at))).toBe(now.getTime());
      expect(await getExport(ctx, byGet, ports)).toMatchObject({
        status: 'failed',
        download_url: null,
      });
      expect(await jobOf(admin, byGet)).toEqual(failedGet);

      const keptBefore = await jobOf(admin, kept);
      expect(keptBefore).toMatchObject({ status: 'succeeded', error: null });
      const seen = { cutoffs: [] as string[], limits: [] as number[] };
      const deps = sweepDeps(admin, jobs, seen);
      await expect(sweepStaleExports(now, deps)).resolves.toBe(1);
      const failedSweep = await jobOf(admin, bySweep);
      expect(failedSweep).toMatchObject({ status: 'failed', error: 'export_failed' });
      expect(Date.parse(String(failedSweep.started_at))).toBe(Date.parse(startedAt));
      expect(failedSweep.finished_at).toBeTruthy();
      expect(await jobOf(admin, byGet)).toEqual(failedGet);
      expect(await jobOf(admin, kept)).toEqual(keptBefore);
      await expect(sweepStaleExports(now, deps)).resolves.toBe(0);
      expect(seen.cutoffs).toEqual([cutoff, cutoff]);
      expect(seen.limits).toEqual([500, 500]);
      expect(await jobOf(admin, bySweep)).toEqual(failedSweep);
      expect(await getExport(ctx, kept, ports)).toMatchObject({
        id: kept,
        status: 'succeeded',
        download_url: null,
      });
      expect(await jobOf(admin, kept)).toEqual(keptBefore);
    } finally {
      const removed = await admin.auth.admin.deleteUser(user.id);
      if (removed.error) throw new Error(`deleteUser ${removed.error.code ?? 'failed'}`);
      const gone = await admin.auth.admin.getUserById(user.id);
      expect(gone.data.user ?? null).toBeNull();
      if (jobs.length) {
        const leftJobs = await admin.from('export_job').select('id').in('id', jobs);
        if (leftJobs.error) boom(leftJobs.error, 'export_job left');
        expect(leftJobs.data).toEqual([]);
      }
      if (reservationId) {
        const leftHold = await admin.from('quota_reservation').select('id').eq('id', reservationId);
        if (leftHold.error) boom(leftHold.error, 'reservation left');
        expect(leftHold.data).toEqual([]);
      }
      const leftUsage = await admin.from('quota_usage').select('user_id').eq('user_id', user.id);
      if (leftUsage.error) boom(leftUsage.error, 'usage left');
      expect(leftUsage.data).toEqual([]);
    }
  }, 60_000);
});
