import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setServiceClient, type ServiceRpcClient } from '@/server/db/supabase';
import { EXPORT_RATE } from '@/server/export/guard';
import { setExportPorts } from '@/server/export/runtime';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';
import { memoryPorts } from './fakes';
import { unzip } from './unzip';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));

import * as entsR from '@/app/api/v1/entries/route';
import * as getR from '@/app/api/v1/exports/[exportId]/route';
import * as postR from '@/app/api/v1/exports/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spsR from '@/app/api/v1/spaces/route';

const st = installMemDeps();
let env: ReturnType<typeof memoryPorts>;
const rateHits = new Map<string, number>();
/** 与 rate-limit 单测相同：注入假 RPC，按 key 计数。未注入时生产路径抛 service_rpc_client_missing。 */
const serviceRpc: ServiceRpcClient = {
  async rpc(fn, args) {
    if (fn !== 'rate_limit_hit') return { data: null, error: { message: fn } };
    const key = String(args.p_key);
    const limit = Number(args.p_limit);
    const count = (rateHits.get(key) ?? 0) + 1;
    rateHits.set(key, count);
    const ok = count <= limit;
    return { data: { ok, retry_after: ok ? 0 : 1 }, error: null };
  },
};

async function flush() {
  const batch = bag.pending.splice(0);
  for (const task of batch) await task();
}

beforeEach(() => {
  bag.pending.length = 0;
  clearRateLimitMemory();
  rateHits.clear();
  setServiceClient(serviceRpc);
  env = memoryPorts(async (userId) => (await st.repo.getQuotaLimits(userId)).export_daily ?? 0);
  setExportPorts(env.ports);
});
afterEach(() => {
  setExportPorts(null);
  setServiceClient(null);
});

describe('POST/GET /exports', () => {
  it('202 后 after() 才打包，GET 拿到签名链接和中文正文', async () => {
    const spaceId = (await call(spsR.POST, 'POST', { body: { name: '算法笔记' } })).body
      ?.id as string;
    const categoryId = (
      await call(catsR.POST, 'POST', { params: { spaceId }, body: { name: '算法' } })
    ).body?.id as string;
    await call(entsR.POST, 'POST', {
      body: { title: '二分查找', category_id: categoryId, content_md: '中文正文' },
    });
    const created = await call(postR.POST, 'POST', { body: { scope: 'space', space_id: spaceId } });
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ status: 'queued', scope: 'space', download_url: null });
    expect(env.storage.objects.size).toBe(0);
    await flush();
    const got = await call(getR.GET, 'GET', { params: { exportId: created.body?.id as string } });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ status: 'succeeded' });
    expect(String(got.body?.download_url)).toContain('https://storage.local/exports/');
    const zip = [...env.storage.objects.values()][0];
    const text = [...unzip(zip).values()].map((b) => b.toString('utf8')).join('\n');
    expect(text).toContain('二分查找');
    expect(text).toContain('中文正文');
  });

  it('未登录 401；缺 space_id 422；他人空间 404；空库 EXPORT_EMPTY', async () => {
    expect((await call(postR.POST, 'POST', { token: null, body: { scope: 'all' } })).status).toBe(
      401,
    );
    const missing = await call(postR.POST, 'POST', { body: { scope: 'space' } });
    expect(missing).toMatchObject({
      status: 422,
      body: { code: 'VALIDATION_ERROR', details: { field: 'space_id', reason: 'required' } },
    });
    const nope = await call(postR.POST, 'POST', {
      body: { scope: 'space', space_id: '33333333-3333-4333-8333-333333333333' },
    });
    expect(nope).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    const empty = await call(postR.POST, 'POST', { body: { scope: 'all' } });
    expect(empty).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
    expect(env.storage.objects.size).toBe(0);
    expect(env.jobs.rows.size).toBe(0);
    expect(env.quota.rows.size).toBe(0);
    expect(bag.pending).toHaveLength(0);
  });

  it('别人的任务 404，过期 410，非法 id 400', async () => {
    const id = '44444444-4444-4444-8444-444444444444';
    await env.jobs.insert({
      id,
      user_id: '55555555-5555-4555-8555-555555555555',
      scope: 'all',
      space_id: null,
      created_at: '2026-10-28T02:00:00.000Z',
    });
    expect((await call(getR.GET, 'GET', { params: { exportId: id } })).status).toBe(404);
    const mine = await env.jobs.insert({
      id: '66666666-6666-4666-8666-666666666666',
      user_id: UID,
      scope: 'all',
      space_id: null,
      created_at: '2026-10-28T02:00:00.000Z',
    });
    await env.jobs.update(UID, mine.id, {
      status: 'succeeded',
      storage_path: 'x',
      expires_at: '2026-10-28T02:00:00.000Z',
    });
    const gone = await call(getR.GET, 'GET', { params: { exportId: mine.id } });
    expect(gone).toMatchObject({
      status: 410,
      body: { code: 'GONE', details: { reason: 'expired' } },
    });
    expect((await call(getR.GET, 'GET', { params: { exportId: 'bad' } })).status).toBe(400);
  });

  it('走 rateLimit：同一用户第 11 次 POST 429 且带 Retry-After', async () => {
    const space = await st.repo.insertSpace({
      user_id: UID,
      name: '笔记',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    });
    const cat = await st.repo.insertCategory({
      user_id: UID,
      space_id: space.id,
      parent_id: null,
      name: '算法',
      sort: 0,
    });
    await st.repo.insertEntry({
      user_id: UID,
      space_id: space.id,
      category_id: cat.id,
      title: '有',
      question: null,
      key_points: [],
      content_md: '正文',
      tags: [],
      difficulty: null,
      source_type: 'manual',
      source_ref_id: null,
      status: 'active',
    });
    st.repo.quotaOverrides.set(UID, { export_daily: 100 });
    const limit = EXPORT_RATE.post.user.limit;
    for (let i = 0; i < limit; i += 1) {
      expect((await call(postR.POST, 'POST', { body: { scope: 'all' } })).status).toBe(202);
    }
    const denied = await call(postR.POST, 'POST', { body: { scope: 'all' } });
    expect(denied.status).toBe(429);
    expect(denied.body).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
