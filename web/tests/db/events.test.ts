/**
 * POST /events 经 Supabase 仓库写入本地 event 表。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只删除本次写入的行。不打印密钥。
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/events/route';
import { server } from '@/mocks/node';
import { setDeps } from '@/server/kb/context';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { trackPrepEvent } from '@/server/kb/services/events';
import { gate, serviceClient, type LocalDb } from './local';

const opened = gate();

type Stored = {
  user_id: string | null;
  anon_id: string | null;
  name: string;
  props: Record<string, unknown>;
  page: string | null;
};

type JsonBody = { code?: string; details?: { field?: string; reason?: string } } | null;

function anonClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function post(body: unknown, ip: string): Promise<{ status: number; body: JsonBody }> {
  const res = await POST(
    new Request('http://localhost/api/v1/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) },
  );
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as JsonBody) : null };
}

async function rowsOf(admin: SupabaseClient, anonId: string): Promise<Stored[]> {
  const read = await admin
    .from('event')
    .select('user_id,anon_id,name,props,page')
    .eq('anon_id', anonId)
    .order('id');
  if (read.error) throw new Error(`event read ${read.error.code ?? 'unknown'}`);
  return (read.data ?? []) as Stored[];
}

/** 无 select 策略时返回空数组；收回 select 时是 42501。两种都算 anon 读不到。 */
async function anonSeesNothing(anon: SupabaseClient, anonId: string) {
  const hidden = await anon.from('event').select('id').eq('anon_id', anonId);
  if (hidden.error) {
    expect(hidden.error.code).toBe('42501');
    return;
  }
  expect(hidden.data).toEqual([]);
}

async function withMarker(
  db: LocalDb,
  fn: (ctx: {
    admin: SupabaseClient;
    anon: SupabaseClient;
    anonId: string;
    ip: string;
  }) => Promise<void>,
) {
  const admin = serviceClient(db);
  const anon = anonClient(db);
  const anonId = `t39-${crypto.randomUUID()}`;
  const ip = `t39-${crypto.randomUUID()}`;
  try {
    await fn({ admin, anon, anonId, ip });
  } finally {
    await admin.from('event').delete().eq('anon_id', anonId);
    await admin.from('rate_limit_counter').delete().eq('key', `events:ip:${ip}`);
  }
}

describe('POST /events 经 Supabase 仓库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
    setDeps(null);
  });

  it('匿名 1 条与 50 条写入成功，anon 读不到', async () => {
    await withMarker(db, async ({ admin, anon, anonId, ip }) => {
      const one = await post(
        { anon_id: anonId, events: [{ name: 'page_view', page: '/one', props: { page: '/one' } }] },
        ip,
      );
      expect(one.status).toBe(202);
      expect(one.body).toBeNull();
      expect(await rowsOf(admin, anonId)).toEqual([
        {
          user_id: null,
          anon_id: anonId,
          name: 'page_view',
          props: { page: '/one' },
          page: '/one',
        },
      ]);
      await anonSeesNothing(anon, anonId);
    });

    await withMarker(db, async ({ admin, anonId, ip }) => {
      const events = Array.from({ length: 50 }, (_, i) => ({
        name: 'page_view',
        page: `/p/${i}`,
        props: { page: `/p/${i}` },
      }));
      const res = await post({ anon_id: anonId, events }, ip);
      expect(res.status).toBe(202);
      const rows = await rowsOf(admin, anonId);
      expect(rows).toHaveLength(50);
      expect(rows.every((row) => row.user_id === null && row.name === 'page_view')).toBe(true);
      expect(rows.map((row) => row.page).sort()).toEqual(events.map((event) => event.page).sort());
      expect(rows.every((row) => row.props.page === row.page)).toBe(true);
    });
  }, 60_000);

  it('51 条拒绝，不落库', async () => {
    await withMarker(db, async ({ admin, anonId, ip }) => {
      const res = await post(
        {
          anon_id: anonId,
          events: Array.from({ length: 51 }, () => ({ name: 'page_view', props: { page: '/x' } })),
        },
        ip,
      );
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'events', reason: 'max_items_50' },
      });
      expect(await rowsOf(admin, anonId)).toEqual([]);
    });
  }, 30_000);

  it('props 超过 4KB 拒绝，不落库', async () => {
    await withMarker(db, async ({ admin, anonId, ip }) => {
      const res = await post(
        {
          anon_id: anonId,
          events: [{ name: 'page_view', props: { page: 'x'.repeat(5000) } }],
        },
        ip,
      );
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'events[0].props', reason: 'max_bytes_4096' },
      });
      expect(await rowsOf(admin, anonId)).toEqual([]);
    });
  }, 30_000);

  it('白名单外 props 被 filterEventProps 剔除后落库', async () => {
    await withMarker(db, async ({ admin, anonId, ip }) => {
      const leaked = '不要落库的检索词';
      const res = await post(
        {
          anon_id: anonId,
          events: [
            {
              name: 'search',
              page: '/search',
              props: {
                mode: 'kw',
                result_count: 4,
                latency_ms: 18,
                query: leaked,
                jd_text: '岗位描述正文不进埋点',
                nested: { a: 1 },
                session_id: 's'.repeat(65),
              },
            },
            { name: 'entry_create', props: { source_type: 'manual', content_md: leaked } },
          ],
        },
        ip,
      );
      expect(res.status).toBe(202);
      const rows = await rowsOf(admin, anonId);
      expect(rows).toEqual([
        {
          user_id: null,
          anon_id: anonId,
          name: 'search',
          props: { mode: 'kw', result_count: 4, latency_ms: 18 },
          page: '/search',
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain(leaked);
    });
  }, 30_000);

  it('prep 敏感字段被 omitPrepSecrets 去掉后落库', async () => {
    const admin = serviceClient(db);
    const secret = '虚构岗位机密段落';
    const jobCardId = crypto.randomUUID();
    try {
      // fail_reason 短于 64，白名单会留下；只有 omitPrepSecrets 会整键丢掉。
      await trackPrepEvent(
        new SupabaseCoreRepo(null, admin),
        null,
        'jd_analyze_fail',
        {
          job_card_id: jobCardId,
          duration_ms: 15,
          skill_count: 2,
          fail_reason: `因${secret}失败`,
          jd_text: secret,
        },
        [secret],
      );
      const found = await admin
        .from('event')
        .select('user_id,anon_id,name,props')
        .eq('name', 'jd_analyze_fail')
        .contains('props', { job_card_id: jobCardId });
      if (found.error) throw new Error(`event read ${found.error.code ?? 'unknown'}`);
      expect(found.data).toEqual([
        {
          user_id: null,
          anon_id: null,
          name: 'jd_analyze_fail',
          props: { job_card_id: jobCardId, duration_ms: 15, skill_count: 2 },
        },
      ]);
      expect(JSON.stringify(found.data)).not.toContain(secret);
    } finally {
      await admin
        .from('event')
        .delete()
        .eq('name', 'jd_analyze_fail')
        .contains('props', { job_card_id: jobCardId });
    }
  }, 30_000);

  it('anon 可插入 user_id 为空的事件，select 为空，别人的 user_id 被拒绝', async () => {
    await withMarker(db, async ({ admin, anon, anonId }) => {
      const inserted = await anon.from('event').insert({
        user_id: null,
        anon_id: anonId,
        name: 'page_view',
        props: { page: '/rls' },
        page: '/rls',
      });
      expect(inserted.error).toBeNull();
      await anonSeesNothing(anon, anonId);
      const seen = await rowsOf(admin, anonId);
      expect(seen).toEqual([
        {
          user_id: null,
          anon_id: anonId,
          name: 'page_view',
          props: { page: '/rls' },
          page: '/rls',
        },
      ]);
      const denied = await anon.from('event').insert({
        user_id: crypto.randomUUID(),
        anon_id: anonId,
        name: 'page_view',
        props: { page: '/deny' },
      });
      expect(denied.error?.code).toBe('42501');
      expect(await rowsOf(admin, anonId)).toHaveLength(1);
    });
  }, 30_000);
});
