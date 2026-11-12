/**
 * 真库：anon 与登录用户不能执行只授予 service_role 的 12 个函数。
 * anon 也不能执行 0009 里授予 authenticated 的 6 个函数。
 * 服务角色调用只读 quota_day_end 作为对照。
 * gate() 不是本机则跳过。调用前后只核对本用户的 quota_usage、
 * 本用户 task_id（t75-<uid>）的 quota_reservation，以及本次 rate key 的 rate_limit_counter。
 * 不数整表，避免并行用例写入别人的行导致抖动。
 * 只删除本次用户、该 task_id 的 quota_reservation，以及本用例若误写入的 rate_limit_counter 行。不打印密钥。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { gate, serviceClient, signIn, type LocalDb } from './local';

const opened = gate();
const MISSING = '00000000-0000-0000-0000-000000000000';
const DAY = '2026-01-01';
const DAY_END = '2026-01-01T16:00:00.000Z';

type RpcArgs = Record<string, string | number | boolean | null | string[] | Record<string, never>>;
type Call = { name: string; args: RpcArgs };
type RpcError = { code?: string; message?: string } | null;

function anonClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function invoke(client: SupabaseClient, call: Call) {
  return client.rpc(call.name, call.args);
}

function expectDenied(error: RpcError, data: unknown, label: string) {
  expect(error?.code, label).toBe('42501');
  expect(error?.message ?? '', label).toMatch(/permission denied/);
  expect(data, label).toBeNull();
}

async function rowCount(
  admin: SupabaseClient,
  table: 'quota_usage' | 'quota_reservation' | 'rate_limit_counter',
  filters: Record<string, string>,
) {
  let query = admin.from(table).select('*', { count: 'exact', head: true });
  for (const [column, value] of Object.entries(filters)) query = query.eq(column, value);
  const read = await query;
  if (read.error || typeof read.count !== 'number') {
    throw new Error(`${table} count ${read.error?.code ?? 'missing'}`);
  }
  return read.count;
}

function serviceCalls(userId: string, rateKey: string): Call[] {
  return [
    {
      name: 'quota_reserve',
      args: { p_user: userId, p_kind: 'jobprep_daily', p_job_card: null, p_task: `t75-${userId}` },
    },
    { name: 'quota_regenerate', args: { p_old: MISSING, p_task: 't75-deny' } },
    {
      name: 'quota_finish',
      args: { p_id: MISSING, p_token: MISSING, p_commit: false, p_reason: 'failed' },
    },
    { name: 'quota_settle', args: { p_id: MISSING, p_token: MISSING } },
    { name: 'quota_release', args: { p_id: MISSING, p_token: MISSING, p_reason: 'failed' } },
    { name: 'quota_step2_failed', args: { p_id: MISSING, p_token: MISSING } },
    { name: 'quota_retry_start', args: { p_id: MISSING } },
    { name: 'quota_release_expired', args: {} },
    { name: 'quota_day_end', args: { d: DAY } },
    { name: 'entry_within_cap', args: { p_user: userId } },
    { name: 'rate_limit_hit', args: { p_key: rateKey, p_limit: 1, p_window_sec: 60 } },
    { name: 'resume_delete', args: { p_user: userId, p_file: MISSING } },
  ];
}

function authenticatedCalls(): Call[] {
  return [
    { name: 'entries_max_value', args: {} },
    { name: 'entry_insert_capped', args: { p_row: {} } },
    { name: 'category_reorder', args: { p_space: MISSING, p_ids: [] } },
    { name: 'space_soft_delete', args: { p_space: MISSING } },
    { name: 'onboarding_complete', args: { p_roles: [], p_spaces: [] } },
    { name: 'category_delete_move', args: { p_category: MISSING, p_target: MISSING } },
  ];
}

describe('service_role RPC 执行拒绝', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;

  it('anon 与登录用户调 12 个函数被拒，anon 调 6 个 authenticated 函数被拒，quota_day_end 对照成功且行数不变', async () => {
    const admin = serviceClient(db);
    const anon = anonClient(db);
    const user = await signIn(db, admin, 't75rpc');
    const taskId = `t75-${user.id}`;
    const rateKey = `t75-01.${crypto.randomUUID()}`;
    const scope = () =>
      Promise.all([
        rowCount(admin, 'quota_usage', { user_id: user.id }),
        rowCount(admin, 'quota_reservation', { user_id: user.id, task_id: taskId }),
        rowCount(admin, 'rate_limit_counter', { key: rateKey }),
      ]);
    try {
      const before = await scope();
      const denied = serviceCalls(user.id, rateKey);
      expect(denied).toHaveLength(12);
      for (const role of [
        ['anon', anon],
        ['user', user.client],
      ] as const) {
        for (const call of denied) {
          const result = await invoke(role[1], call);
          expectDenied(result.error, result.data, `${role[0]} ${call.name}`);
        }
      }
      const anonOnly = authenticatedCalls();
      expect(anonOnly).toHaveLength(6);
      for (const call of anonOnly) {
        const result = await invoke(anon, call);
        expectDenied(result.error, result.data, `anon ${call.name}`);
      }
      const day = await admin.rpc('quota_day_end', { d: DAY });
      expect(day.error, 'admin quota_day_end').toBeNull();
      const raw = Array.isArray(day.data) ? day.data[0] : day.data;
      expect(new Date(String(raw)).toISOString()).toBe(DAY_END);
      expect(await scope()).toEqual(before);
    } finally {
      await admin.from('quota_reservation').delete().eq('user_id', user.id).eq('task_id', taskId);
      await admin.from('rate_limit_counter').delete().eq('key', rateKey);
      await admin.auth.admin.deleteUser(user.id);
    }
  }, 60_000);
});
