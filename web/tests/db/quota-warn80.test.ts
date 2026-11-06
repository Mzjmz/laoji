import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { supabaseExportPorts } from '@/server/export/supabase';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { gate, serviceClient, signIn, type LocalDb } from './local';

/** 真库 0003/0015、导出路径、0007。gate() 非本机则跳过。改列移动时间，不睡眠。只删本次用户。 */
const opened = gate();
const JD = '岗'.repeat(50);
const PAST = '2000-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
type Usage = { used: number; reserved: number };
type Hold = { id: string; warn80: boolean; lease: string; day: string };
type Admin = SupabaseClient;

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
function rpcBool(data: unknown): boolean {
  if (typeof data === 'boolean') return data;
  if (Array.isArray(data)) return rpcBool(data[0]);
  const row = rowOf(data);
  return !!row && Object.values(row).some((value) => value === true);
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
function shiftDay(day: string, delta: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + delta))
    .toISOString()
    .slice(0, 10);
}
function shanghaiToday(): string {
  return dayText(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()),
  );
}
function boom(error: { code?: string } | null, op: string): never {
  throw new Error(`${op} ${error?.code ?? 'failed'}`);
}

async function withUser<T>(db: LocalDb, fn: (ctx: { admin: Admin; userId: string }) => Promise<T>) {
  const admin = serviceClient(db);
  const user = await signIn(db, admin, 'warn80');
  try {
    return await fn({ admin, userId: user.id });
  } finally {
    await admin.auth.admin.deleteUser(user.id);
  }
}
async function setLimit(admin: Admin, userId: string, key: string, value: number) {
  const existing = await admin
    .from('quota_config')
    .select('id')
    .eq('key', key)
    .eq('user_id', userId)
    .maybeSingle();
  if (existing.error) boom(existing.error, 'limit');
  const saved = existing.data?.id
    ? await admin.from('quota_config').update({ default_value: value }).eq('id', existing.data.id)
    : await admin.from('quota_config').insert({ key, default_value: value, user_id: userId });
  if (saved.error) boom(saved.error, 'limit');
}
async function makeCard(admin: Admin, userId: string): Promise<string> {
  const created = await admin
    .from('job_card')
    .insert({ user_id: userId, title: '数据开发', jd_text: JD })
    .select('id')
    .single();
  if (created.error || !created.data?.id) boom(created.error, 'job_card');
  return String(created.data.id);
}
async function usage(admin: Admin, userId: string, key: string, day: string): Promise<Usage> {
  const read = await admin
    .from('quota_usage')
    .select('used,reserved')
    .eq('user_id', userId)
    .eq('key', key)
    .eq('date', day)
    .maybeSingle();
  if (read.error) boom(read.error, 'usage');
  if (!read.data) return { used: 0, reserved: 0 };
  return { used: num(read.data.used), reserved: num(read.data.reserved) };
}
async function warnEvents(admin: Admin, userId: string) {
  const read = await admin
    .from('event')
    .select('name,props')
    .eq('user_id', userId)
    .eq('name', 'quota_warn');
  if (read.error) boom(read.error, 'event');
  return (read.data ?? []).map((item) => ({ name: String(item.name), props: item.props }));
}
async function warnDays(admin: Admin, userId: string, kind: string): Promise<string[]> {
  const read = await admin
    .from('quota_warn_log')
    .select('quota_date')
    .eq('user_id', userId)
    .eq('kind', kind);
  if (read.error) boom(read.error, 'warn');
  return (read.data ?? []).map((item) => dayText(item.quota_date)).sort();
}
async function shiftWarn(admin: Admin, userId: string, kind: string, from: string, to: string) {
  const updated = await admin
    .from('quota_warn_log')
    .update({ quota_date: to })
    .eq('user_id', userId)
    .eq('kind', kind)
    .eq('quota_date', from);
  if (updated.error) boom(updated.error, 'shift');
}
async function reserve(
  admin: Admin,
  userId: string,
  kind: string,
  cardId: string | null,
  task: string,
) {
  const result = await admin.rpc('quota_reserve', {
    p_user: userId,
    p_kind: kind,
    p_job_card: cardId,
    p_task: task,
  });
  if (result.error) boom(result.error, 'quota_reserve');
  const body = rowOf(result.data);
  const id = typeof body?.id === 'string' ? body.id : null;
  if (!id) return null;
  const got = await admin
    .from('quota_reservation')
    .select('lease_token,quota_date')
    .eq('id', id)
    .maybeSingle();
  if (got.error || !got.data?.lease_token) boom(got.error, 'lease');
  const hold: Hold = {
    id,
    warn80: body?.warn80 === true,
    lease: String(got.data.lease_token),
    day: dayText(got.data.quota_date),
  };
  return hold;
}
async function settle(admin: Admin, hold: Hold, token = hold.lease): Promise<boolean> {
  const result = await admin.rpc('quota_settle', { p_id: hold.id, p_token: token });
  if (result.error) boom(result.error, 'quota_settle');
  return rpcBool(result.data);
}
async function release(admin: Admin, hold: Hold, reason: string): Promise<boolean> {
  const result = await admin.rpc('quota_release', {
    p_id: hold.id,
    p_token: hold.lease,
    p_reason: reason,
  });
  if (result.error) boom(result.error, 'quota_release');
  return rpcBool(result.data);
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
async function loadDay(admin: Admin, id: string): Promise<string> {
  const read = await admin.from('quota_reservation').select('quota_date').eq('id', id).single();
  if (read.error || !read.data) boom(read.error, 'day');
  return dayText(read.data.quota_date);
}

describe('配额与 warn80 结算真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('结算记一次，释放不计，重复结算不改行，跨 80% 同日只写一行，超限拒绝', async () => {
    await withUser(db, async ({ admin, userId }) => {
      const key = 'jobprep_daily';
      await setLimit(admin, userId, key, 5);
      const hold = async (name: string) => {
        const row = await reserve(admin, userId, key, await makeCard(admin, userId), name);
        if (!row) throw new Error('reserve missing');
        return row;
      };
      const cell = (day: string) => usage(admin, userId, key, day);
      const logs = () => warnDays(admin, userId, key);

      const released = await hold('rel');
      const day = released.day;
      expect(released.warn80).toBe(false);
      expect(await cell(day)).toEqual({ used: 0, reserved: 1 });
      expect(await release(admin, released, 'step1_failed')).toBe(true);
      expect(await release(admin, released, 'failed')).toBe(false);
      expect(await cell(day)).toEqual({ used: 0, reserved: 0 });
      expect(await logs()).toEqual([]);
      expect((await reservation(admin, released.id)).release_reason).toBe('step1_failed');

      for (const name of ['s1', 's2', 's3']) {
        const row = await hold(name);
        expect(row.warn80).toBe(false);
        expect(await settle(admin, row)).toBe(true);
      }
      expect(await cell(day)).toEqual({ used: 3, reserved: 0 });
      expect(await logs()).toEqual([]);

      const card = await makeCard(admin, userId);
      const cross = await reserve(admin, userId, key, card, 'cross');
      if (!cross) throw new Error('reserve missing');
      expect(cross.warn80).toBe(false);
      expect(await logs()).toEqual([]);
      expect((await reserve(admin, userId, key, card, 'cross'))?.id).toBe(cross.id);
      expect(await cell(day)).toEqual({ used: 3, reserved: 1 });
      expect(await settle(admin, cross, crypto.randomUUID())).toBe(false);
      expect(await cell(day)).toEqual({ used: 3, reserved: 1 });
      expect(await settle(admin, cross)).toBe(true);
      expect(await cell(day)).toEqual({ used: 4, reserved: 0 });
      expect(await logs()).toEqual([day]);
      const settled = await reservation(admin, cross.id);
      expect(await settle(admin, cross)).toBe(false);
      expect(await reservation(admin, cross.id)).toEqual(settled);

      const fifth = await hold('fifth');
      expect(await settle(admin, fifth)).toBe(true);
      expect(await cell(day)).toEqual({ used: 5, reserved: 0 });
      expect(await logs()).toEqual([day]);
      expect(await reserve(admin, userId, key, await makeCard(admin, userId), 'over')).toBeNull();
      expect(await cell(day)).toEqual({ used: 5, reserved: 0 });

      await setLimit(admin, userId, key, 6);
      await shiftWarn(admin, userId, key, day, shiftDay(day, -1));
      expect(await settle(admin, await hold('next'))).toBe(true);
      expect(await logs()).toEqual([shiftDay(day, -1), day].sort());
      await setLimit(admin, userId, key, 7);
      expect(await release(admin, await hold('keep'), 'failed')).toBe(true);
      expect(await cell(day)).toEqual({ used: 6, reserved: 0 });
      expect(await logs()).toEqual([shiftDay(day, -1), day].sort());
    });
  }, 60_000);

  it('settleQuota 跨过 80% 时 warn80 为 true，同日再结算为 false', async () => {
    await withUser(db, async ({ admin, userId }) => {
      const key = 'qa_daily';
      await setLimit(admin, userId, key, 5);
      const chat = new SupabaseCoreRepo(null, admin);
      const day = shanghaiToday();
      const cell = () => usage(admin, userId, key, day);
      const logs = () => warnDays(admin, userId, key);
      for (let i = 0; i < 3; i += 1) {
        expect(await chat.reserveQuota(userId, key, day)).toBe(true);
        expect(await chat.settleQuota(userId, key, day, 5)).toEqual({
          remaining: 4 - i,
          warn80: false,
        });
      }
      expect(await cell()).toEqual({ used: 3, reserved: 0 });
      expect(await logs()).toEqual([]);
      expect(await chat.reserveQuota(userId, key, day)).toBe(true);
      await chat.releaseQuota(userId, key, day);
      expect(await cell()).toEqual({ used: 3, reserved: 0 });
      expect(await logs()).toEqual([]);

      expect(await chat.reserveQuota(userId, key, day)).toBe(true);
      expect(await chat.settleQuota(userId, key, day, 5)).toEqual({ remaining: 1, warn80: true });
      expect(await logs()).toEqual([day]);
      expect(await chat.reserveQuota(userId, key, day)).toBe(true);
      expect(await chat.settleQuota(userId, key, day, 5)).toEqual({ remaining: 0, warn80: false });
      expect(await cell()).toEqual({ used: 5, reserved: 0 });
      expect(await logs()).toEqual([day]);
      expect(await chat.reserveQuota(userId, key, day)).toBe(false);
    });
  }, 60_000);

  it('导出 reserve、settle、release 与日额规则相同', async () => {
    await withUser(db, async ({ admin, userId }) => {
      const key = 'export_daily';
      await setLimit(admin, userId, key, 3);
      const quota = supabaseExportPorts(admin).quota;
      const take = async () => {
        const row = await quota.reserve(userId, crypto.randomUUID());
        if (!row) throw new Error('export reserve missing');
        return row;
      };
      const released = await take();
      const day = await loadDay(admin, released.id);
      const cell = () => usage(admin, userId, key, day);
      const logs = () => warnDays(admin, userId, key);
      expect(await cell()).toEqual({ used: 0, reserved: 1 });
      await quota.release(userId, released);
      expect(await cell()).toEqual({ used: 0, reserved: 0 });
      expect(await logs()).toEqual([]);
      expect(await reservation(admin, released.id)).toMatchObject({
        status: 'released',
        release_reason: 'failed',
      });
      await expect(quota.release(userId, released)).rejects.toThrow('quota_release failed');

      const task = crypto.randomUUID();
      const first = await quota.reserve(userId, task);
      expect(await quota.reserve(userId, task)).toEqual(first);
      expect(await cell()).toEqual({ used: 0, reserved: 1 });
      if (!first) throw new Error('export reserve missing');
      expect(await quota.settle(userId, first)).toEqual({ remaining: 2, warn80: false });
      expect(await cell()).toEqual({ used: 1, reserved: 0 });
      expect(await logs()).toEqual([]);
      expect(await warnEvents(admin, userId)).toEqual([]);
      await expect(quota.settle(userId, first)).rejects.toThrow('quota_settle failed');
      expect(await cell()).toEqual({ used: 1, reserved: 0 });
      expect((await reservation(admin, first.id)).status).toBe('settled');
      expect(await warnEvents(admin, userId)).toEqual([]);

      const second = await take();
      expect(await logs()).toEqual([]);
      expect(await quota.settle(userId, second)).toEqual({ remaining: 1, warn80: true });
      expect(await cell()).toEqual({ used: 2, reserved: 0 });
      expect(await logs()).toEqual([day]);
      expect(await warnEvents(admin, userId)).toEqual([
        { name: 'quota_warn', props: { key: 'export_daily', used: 2, limit: 3 } },
      ]);
      expect(await quota.settle(userId, await take())).toEqual({ remaining: 0, warn80: false });
      expect(await cell()).toEqual({ used: 3, reserved: 0 });
      expect(await logs()).toEqual([day]);
      expect(await warnEvents(admin, userId)).toHaveLength(1);
      expect(await quota.reserve(userId, crypto.randomUUID())).toBeNull();
      expect(await cell()).toEqual({ used: 3, reserved: 0 });
      const wiped = await admin
        .from('event')
        .delete()
        .eq('user_id', userId)
        .eq('name', 'quota_warn');
      if (wiped.error) boom(wiped.error, 'event');
    });
  }, 60_000);

  it('直接调用 quota_release_expired 只释放已过期的预留', async () => {
    await withUser(db, async ({ admin, userId }) => {
      const key = 'jobprep_daily';
      await setLimit(admin, userId, key, 10);
      const mk = async (name: string) => {
        const row = await reserve(admin, userId, key, await makeCard(admin, userId), name);
        if (!row) throw new Error('reserve missing');
        return row;
      };
      const running = await mk('run');
      const waiting = await mk('wait');
      const live = await mk('live');
      const done = await mk('done');
      expect(await settle(admin, done)).toBe(true);
      const expire = async (id: string, phase?: string) => {
        const patch: { expires_at: string; phase?: string } = { expires_at: PAST };
        if (phase) patch.phase = phase;
        const updated = await admin.from('quota_reservation').update(patch).eq('id', id);
        if (updated.error) boom(updated.error, 'expire');
      };
      await expire(running.id);
      await expire(waiting.id, 'awaiting_retry');
      await expire(done.id);
      const kept = await admin
        .from('quota_reservation')
        .update({ expires_at: FUTURE })
        .eq('id', live.id);
      if (kept.error) boom(kept.error, 'expire');

      expect(await releaseExpired(admin)).toBeGreaterThanOrEqual(2);
      const row = (id: string) => reservation(admin, id);
      expect(await row(running.id)).toMatchObject({
        status: 'released',
        release_reason: 'expired',
      });
      expect((await row(running.id)).released_at).toBeTruthy();
      expect(await row(waiting.id)).toMatchObject({
        status: 'released',
        release_reason: 'expired',
      });
      expect(await row(live.id)).toMatchObject({ status: 'reserved', release_reason: null });
      expect(await row(done.id)).toMatchObject({ status: 'settled', release_reason: null });
      expect(await usage(admin, userId, key, running.day)).toEqual({ used: 1, reserved: 1 });
      expect(await warnDays(admin, userId, key)).toEqual([]);
      const before = await reservation(admin, live.id);
      await releaseExpired(admin);
      expect(await reservation(admin, live.id)).toEqual(before);
      expect(await usage(admin, userId, key, running.day)).toEqual({ used: 1, reserved: 1 });
    });
  }, 60_000);
});
