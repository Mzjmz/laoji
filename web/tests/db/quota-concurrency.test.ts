/**
 * L3 配额并发。本机 Supabase 55321。用户邮箱前缀 l3q-。
 * export_daily 走已有 quota_reserve / quota_settle / quota_release。
 * organize_daily 走仓库比较更新（qa / organize / ppt 不能调用 quota_reserve）。
 * 20 路并发只剩 K 次时恰好 K 笔成功，used+reserved 不超过上限。
 * 失败释放后 reserved 回到 0、used 不变；再预留成功一次。
 * 同一笔预留并发结算与释放只有一边生效，used 不加两次。
 * 没有本机 URL 时跳过。只删本次用户及其事件。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { setDeps } from '@/server/kb/context';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { gate, serviceClient, type LocalDb } from './local';

const opened = gate();
const K = 3;
const N = 20;

type Admin = SupabaseClient;
type Hold = { id: string; lease: string };
type Usage = { used: number; reserved: number };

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
function boom(error: { code?: string } | null, op: string): never {
  throw new Error(`${op} ${error?.code ?? 'failed'}`);
}
function shanghaiToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}
function assertApi(url: string): void {
  if (new URL(url).port !== '55321') throw new Error('refusing non-55321 api');
}

async function openUser(db: LocalDb) {
  const admin = serviceClient(db);
  const email = `l3q-${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) boom(created.error, 'createUser');
  const client = createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session) boom(signed.error, 'signIn');
  return { admin, client, id: created.data.user.id };
}

async function setLimit(admin: Admin, userId: string, key: string, value: number) {
  const saved = await admin
    .from('quota_config')
    .insert({ key, default_value: value, user_id: userId });
  if (saved.error) boom(saved.error, 'limit');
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
async function reserve(admin: Admin, userId: string, task: string): Promise<Hold | null> {
  const result = await admin.rpc('quota_reserve', {
    p_user: userId,
    p_kind: 'export_daily',
    p_job_card: null,
    p_task: task,
  });
  if (result.error) boom(result.error, 'quota_reserve');
  const id = rowOf(result.data)?.id;
  if (typeof id !== 'string') return null;
  const got = await admin
    .from('quota_reservation')
    .select('lease_token')
    .eq('id', id)
    .maybeSingle();
  if (got.error || !got.data?.lease_token) boom(got.error, 'lease');
  return { id, lease: String(got.data.lease_token) };
}
async function finish(admin: Admin, hold: Hold, settle: boolean): Promise<boolean> {
  const result = settle
    ? await admin.rpc('quota_settle', { p_id: hold.id, p_token: hold.lease })
    : await admin.rpc('quota_release', {
        p_id: hold.id,
        p_token: hold.lease,
        p_reason: 'failed',
      });
  if (result.error) boom(result.error, settle ? 'quota_settle' : 'quota_release');
  return rpcBool(result.data);
}

async function during<T>(read: () => Promise<number>, run: () => Promise<T>) {
  let peak = 0;
  let stop = false;
  const watch = (async () => {
    while (!stop) {
      const sum = await read();
      if (sum > peak) peak = sum;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  try {
    return { value: await run(), peak };
  } finally {
    stop = true;
    await watch;
  }
}

describe('配额并发真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
    setDeps(null);
    assertApi(db.url);
  });

  it('20 路只剩 3 次时恰好 3 笔成功，失败释放后可再试，同一笔结算与释放只生效一次', async () => {
    const { admin, client, id } = await openUser(db);
    const day = shanghaiToday();
    try {
      await setLimit(admin, id, 'export_daily', K);
      await setLimit(admin, id, 'organize_daily', K);
      const readExport = () =>
        usage(admin, id, 'export_daily', day).then((cell) => cell.used + cell.reserved);
      const burst = await during(readExport, () =>
        Promise.all(Array.from({ length: N }, (_, i) => reserve(admin, id, `l3q-${i}`))),
      );
      const holds = burst.value.filter((item): item is Hold => item !== null);
      expect(holds).toHaveLength(K);
      expect(burst.value.filter((item) => item === null)).toHaveLength(N - K);
      const afterReserve = await usage(admin, id, 'export_daily', day);
      expect(afterReserve).toEqual({ used: 0, reserved: K });
      expect(Math.max(burst.peak, afterReserve.used + afterReserve.reserved)).toBeLessThanOrEqual(
        K,
      );
      const refunds = await Promise.all(holds.map((hold) => finish(admin, hold, false)));
      expect(refunds.every(Boolean)).toBe(true);
      expect(await usage(admin, id, 'export_daily', day)).toEqual({ used: 0, reserved: 0 });
      const again = await reserve(admin, id, 'l3q-retry');
      if (!again) throw new Error('retry');
      expect(await usage(admin, id, 'export_daily', day)).toEqual({ used: 0, reserved: 1 });
      const raced = await Promise.all([
        ...Array.from({ length: 8 }, () => finish(admin, again, true)),
        ...Array.from({ length: 8 }, () => finish(admin, again, false)),
      ]);
      expect(raced.filter(Boolean)).toHaveLength(1);
      const racedCell = await usage(admin, id, 'export_daily', day);
      expect(racedCell.reserved).toBe(0);
      const racedRow = await admin
        .from('quota_reservation')
        .select('status')
        .eq('id', again.id)
        .single();
      if (racedRow.error || !racedRow.data) boom(racedRow.error, 'status');
      expect(racedRow.data.status === 'settled' || racedRow.data.status === 'released').toBe(true);
      expect(racedCell.used).toBe(racedRow.data.status === 'settled' ? 1 : 0);

      const repo = new SupabaseCoreRepo(client, admin);
      const readOrganize = () =>
        usage(admin, id, 'organize_daily', day).then((cell) => cell.used + cell.reserved);
      const admitted = await during(readOrganize, () =>
        Promise.all(Array.from({ length: N }, () => repo.reserveQuota(id, 'organize_daily', day))),
      );
      expect(admitted.value.filter(Boolean)).toHaveLength(K);
      expect(admitted.value.filter((ok) => !ok)).toHaveLength(N - K);
      expect(await usage(admin, id, 'organize_daily', day)).toEqual({ used: 0, reserved: K });
      expect(admitted.peak).toBeLessThanOrEqual(K);
      await Promise.all(
        Array.from({ length: K }, () => repo.releaseQuota(id, 'organize_daily', day)),
      );
      expect(await usage(admin, id, 'organize_daily', day)).toEqual({ used: 0, reserved: 0 });
      expect(await repo.reserveQuota(id, 'organize_daily', day)).toBe(true);
      await Promise.all([
        repo.settleQuota(id, 'organize_daily', day, K),
        repo.releaseQuota(id, 'organize_daily', day),
      ]);
      const organized = await usage(admin, id, 'organize_daily', day);
      expect(organized.used + organized.reserved).toBeLessThanOrEqual(1);
      expect(organized.reserved).toBe(0);
    } finally {
      setDeps(null);
      const events = await admin.from('event').delete().eq('user_id', id).select('id');
      const tables = [
        'quota_reservation',
        'quota_usage',
        'quota_config',
        'quota_warn_log',
        'job_card',
        'ppt_project',
        'conversation',
      ] as const;
      const counts = [`events=${events.data?.length ?? 0}`];
      for (const table of tables) {
        const read = await admin
          .from(table)
          .select('*', { count: 'exact', head: true })
          .eq('user_id', id);
        counts.push(`${table}=${read.count ?? 0}`);
      }
      console.log(`l3q-cleanup ${counts.join(' ')}`);
      await admin.auth.admin.deleteUser(id);
    }
  }, 120_000);
});
