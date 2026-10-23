import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { SIGNED_URL_SEC } from '@/server/export/service';
import { supabaseExportPorts } from '@/server/export/supabase';

type Result = { data: unknown; error: { message: string } | null };

/** 不连网：记录 rpc / 表 / storage 调用，按表返回脚本结果。 */
function fakeClient() {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const writes: { op: string; table: string; row: unknown; eqs: string[] }[] = [];
  const uploads: { bucket: string; path: string; opts: unknown }[] = [];
  const signs: { bucket: string; path: string; exp: number }[] = [];
  let reserveId: string | null = 'res-1';
  const client = {
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      if (fn === 'quota_reserve')
        return Promise.resolve({ data: { id: reserveId, warn80: false }, error: null });
      return Promise.resolve({ data: true, error: null });
    },
    from(table: string) {
      const eqs: string[] = [];
      let inserted: Record<string, unknown> | null = null;
      const api = {
        select() {
          return api;
        },
        insert(row: Record<string, unknown>) {
          inserted = row;
          writes.push({ op: 'insert', table, row, eqs });
          return api;
        },
        update(row: Record<string, unknown>) {
          writes.push({ op: 'update', table, row, eqs });
          return api;
        },
        eq(col: string, val: unknown) {
          eqs.push(`${col}=${String(val)}`);
          return api;
        },
        single() {
          const data = inserted
            ? {
                ...inserted,
                storage_path: null,
                file_key: null,
                error: null,
                started_at: null,
                finished_at: null,
                expires_at: null,
              }
            : null;
          return Promise.resolve({
            data,
            error: data ? null : { message: 'no row' },
          } satisfies Result);
        },
        maybeSingle() {
          if (table === 'quota_reservation') {
            return Promise.resolve({ data: { lease_token: 'lease-1' }, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then(ok: (v: Result) => unknown, bad?: (e: unknown) => unknown) {
          return Promise.resolve({ data: null, error: null }).then(ok, bad);
        },
      };
      return api;
    },
    storage: {
      from(bucket: string) {
        return {
          upload(path: string, _body: Buffer, opts: unknown) {
            uploads.push({ bucket, path, opts });
            return Promise.resolve({ error: null });
          },
          createSignedUrl(path: string, exp: number) {
            signs.push({ bucket, path, exp });
            return Promise.resolve({
              data: { signedUrl: `https://signed.test/${path}` },
              error: null,
            });
          },
        };
      },
    },
  };
  return {
    client: client as unknown as SupabaseClient,
    rpcCalls,
    writes,
    uploads,
    signs,
    setReserveId(id: string | null) {
      reserveId = id;
    },
  };
}

describe('supabase export ports', () => {
  it('预留 export_daily、上传私有桶、签名 24h，更新时同步 file_key', async () => {
    const fake = fakeClient();
    const ports = supabaseExportPorts(fake.client);
    const job = await ports.jobs.insert({
      id: '11111111-1111-4111-8111-111111111111',
      user_id: '22222222-2222-4222-8222-222222222222',
      scope: 'all',
      space_id: null,
      created_at: '2026-10-28T02:00:00.000Z',
    });
    expect(job.status).toBe('queued');
    expect(fake.writes[0]).toMatchObject({ op: 'insert', table: 'export_job' });
    const reserved = await ports.quota.reserve(job.user_id, job.id);
    expect(reserved).toEqual({ id: 'res-1', lease: 'lease-1' });
    expect(fake.rpcCalls[0]).toEqual({
      fn: 'quota_reserve',
      args: { p_user: job.user_id, p_kind: 'export_daily', p_job_card: null, p_task: job.id },
    });
    await ports.storage.upload(`${job.user_id}/${job.id}.zip`, Buffer.from('zip'));
    expect(fake.uploads[0]).toMatchObject({
      bucket: 'exports',
      path: `${job.user_id}/${job.id}.zip`,
      opts: { contentType: 'application/zip', upsert: true },
    });
    await ports.jobs.update(job.user_id, job.id, {
      status: 'succeeded',
      storage_path: `${job.user_id}/${job.id}.zip`,
    });
    expect(fake.writes[1].row).toMatchObject({
      status: 'succeeded',
      storage_path: `${job.user_id}/${job.id}.zip`,
      file_key: `${job.user_id}/${job.id}.zip`,
    });
    expect(fake.writes[1].eqs).toEqual([`id=${job.id}`, `user_id=${job.user_id}`]);
    const url = await ports.storage.signedUrl(`${job.user_id}/${job.id}.zip`, SIGNED_URL_SEC);
    expect(url).toBe(`https://signed.test/${job.user_id}/${job.id}.zip`);
    expect(fake.signs[0].exp).toBe(SIGNED_URL_SEC);
    await ports.quota.settle(job.user_id, reserved!);
    expect(fake.rpcCalls[1].fn).toBe('quota_settle');
    await ports.quota.release(job.user_id, reserved!);
    expect(fake.rpcCalls[2]).toMatchObject({
      fn: 'quota_release',
      args: { p_id: 'res-1', p_token: 'lease-1', p_reason: 'failed' },
    });
    fake.setReserveId(null);
    expect(await ports.quota.reserve(job.user_id, 'other-task')).toBeNull();
    expect(await ports.jobs.get(job.user_id, job.id)).toBeNull();
  });
});
