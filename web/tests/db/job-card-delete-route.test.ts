/**
 * FIX-JC-DELETE：岗位卡删除的路由层真库。
 * PREP_REPO=supabase 时 DELETE / GET / 列表走 getPrepDeps(req).repo。
 * 不调用 SupabaseJobCardRepo.delete。仓库层软删仍由 prep-repo.test.ts 覆盖。
 * openapi deleteJobCard 与路由都是 204。没有本机 URL 时 gate() 跳过，不连接远程库。
 * 只删除本次用户（级联清掉岗位卡）和本次事件。不打印密钥。
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { DELETE, GET as getCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import { GET as listCards, POST as createCard } from '@/app/api/v1/job-cards/route';
import { server } from '@/mocks/node';
import { setDeps } from '@/server/kb/context';
import { setPrepDeps } from '@/server/prep/deps';
import { gate, withUsers, type LocalDb } from './local';

const opened = gate();
const JD = '岗'.repeat(50);

type Json = {
  id?: string;
  code?: string;
  items?: { id?: string }[];
} | null;

type Stored = { deleted_at: string | null; jd_text: string | null; title: string };

type CardRoute = (
  req: Request,
  ctx: { params: Promise<{ jobCardId: string }> },
) => Promise<Response>;

type ListRoute = (
  req: Request,
  ctx: { params: Promise<Record<string, never>> },
) => Promise<Response>;

function raise(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

async function bearer(client: SupabaseClient): Promise<string> {
  const session = await client.auth.getSession();
  const token = session.data.session?.access_token;
  if (session.error || !token) raise('session', session.error?.code);
  return token;
}

async function insertProfile(admin: SupabaseClient, userId: string) {
  const got = await admin.auth.admin.getUserById(userId);
  const email = got.data.user?.email;
  if (got.error || !email) raise('user', got.error?.code);
  const inserted = await admin.from('profile').insert({
    id: userId,
    email,
    agreed_terms_version: '2026-10-v1',
    agreed_at: new Date().toISOString(),
  });
  if (inserted.error) raise('profile', inserted.error.code);
}

async function jobRow(admin: SupabaseClient, id: string): Promise<Stored> {
  const row = await admin
    .from('job_card')
    .select('deleted_at,jd_text,title')
    .eq('id', id)
    .maybeSingle();
  if (row.error || !row.data) raise('job_card', row.error?.code);
  return row.data as Stored;
}

function request(method: string, path: string, token: string, body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function send(res: Promise<Response>): Promise<{ status: number; json: Json }> {
  const response = await res;
  const text = await response.text();
  return { status: response.status, json: text ? (JSON.parse(text) as Json) : null };
}

function cardParams(jobCardId: string) {
  return { params: Promise.resolve({ jobCardId }) };
}

async function create(token: string, title: string): Promise<string> {
  const res = await send(
    (createCard as ListRoute)(
      request('POST', '/api/v1/job-cards', token, { title, company: '老己', jd_text: JD }),
      { params: Promise.resolve({}) },
    ),
  );
  if (res.status !== 201 || typeof res.json?.id !== 'string') raise('create', res.json?.code);
  return res.json.id;
}

function remove(token: string, id: string) {
  return send(
    (DELETE as CardRoute)(request('DELETE', `/api/v1/job-cards/${id}`, token), cardParams(id)),
  );
}

function readCard(token: string, id: string) {
  return send(
    (getCard as CardRoute)(request('GET', `/api/v1/job-cards/${id}`, token), cardParams(id)),
  );
}

function list(token: string) {
  return send(
    (listCards as ListRoute)(request('GET', '/api/v1/job-cards', token), {
      params: Promise.resolve({}),
    }),
  );
}

describe('岗位卡删除路由真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
    setDeps(null);
    setPrepDeps(null);
  });

  it('FIX-JC-DELETE PREP_REPO=supabase 时 DELETE 返回 204，软删并清空 jd_text，他人与重复删除不改行', async () => {
    const prev = process.env.PREP_REPO;
    process.env.PREP_REPO = 'supabase';
    setDeps(null);
    setPrepDeps(null);
    try {
      await withUsers(db, async ({ admin, a, b }) => {
        await insertProfile(admin, a.id);
        await insertProfile(admin, b.id);
        const tokenA = await bearer(a.client);
        const tokenB = await bearer(b.client);
        try {
          const keptId = await create(tokenA, '留下');
          const id = await create(tokenA, '待删');
          const live = await jobRow(admin, id);
          expect(live).toEqual({ deleted_at: null, jd_text: JD, title: '待删' });

          const foreign = await remove(tokenB, id);
          expect(foreign.status).toBe(404);
          expect(foreign.json).toMatchObject({ code: 'NOT_FOUND' });
          expect(await jobRow(admin, id)).toEqual(live);

          const deleted = await remove(tokenA, id);
          expect(deleted.status).toBe(204);
          expect(deleted.json).toBeNull();
          const stored = await jobRow(admin, id);
          expect(stored.title).toBe('待删');
          expect(stored.deleted_at).toEqual(expect.any(String));
          expect(stored.deleted_at).not.toBe('');
          expect(stored.jd_text).toBeNull();

          const got = await readCard(tokenA, id);
          expect(got.status).toBe(404);
          expect(got.json).toMatchObject({ code: 'NOT_FOUND' });
          const listed = await list(tokenA);
          expect(listed.status).toBe(200);
          expect(listed.json?.items?.map((item) => item.id)).toEqual([keptId]);
          const kept = await readCard(tokenA, keptId);
          expect(kept.status).toBe(200);
          expect(kept.json?.id).toBe(keptId);

          const foreignAgain = await remove(tokenB, id);
          expect(foreignAgain.status).toBe(404);
          expect(foreignAgain.json).toMatchObject({ code: 'NOT_FOUND' });
          expect(await jobRow(admin, id)).toEqual(stored);

          const again = await remove(tokenA, id);
          expect(again.status).toBe(404);
          expect(again.json).toMatchObject({ code: 'NOT_FOUND' });
          expect(await jobRow(admin, id)).toEqual(stored);
        } finally {
          await admin.from('event').delete().eq('user_id', a.id);
          await admin.from('event').delete().eq('user_id', b.id);
        }
      });
    } finally {
      if (prev === undefined) delete process.env.PREP_REPO;
      else process.env.PREP_REPO = prev;
      setDeps(null);
      setPrepDeps(null);
    }
  }, 60_000);
});
