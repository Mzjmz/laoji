/**
 * T71-01：条目路由默认依赖走真 JWT / PostgREST。
 * 直接调用 POST/GET /entries 与 GET/PATCH /entries/{entryId} 的处理函数（Request → HTTP 状态）。
 * 不 new EntriesRepo，不 setDeps。getDeps(req) 用路由加载时注册的 Supabase 工厂。
 * 本机 Auth 创建 A/B，请求只带该用户的 GoTrue access token。admin 只读行旁证。
 * 空间和分类由登录用户自己的客户端写入。没有本机 URL 时 gate() 跳过，不连接远程库。
 * 不测 title_asc，不改 entries_max。不打印密钥。事件按 user_id 先删（外键是 on delete set null）。
 *
 * 运行：本机 API 为 127.0.0.1:55321。在 wt/S-CFG 用缓存的 Supabase CLI 2.122.0 执行
 * `status -o env`，只把 SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_SERVICE_ROLE_KEY 放进测试进程。
 * 另设 LLM_MODE=mock，避免加载 deps 时调用真实模型。在 web 目录：
 * pnpm exec vitest run tests/db/kb-entries-route.test.ts --maxWorkers=1 --no-file-parallelism
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GET as getEntryRoute,
  PATCH as patchEntryRoute,
} from '@/app/api/v1/entries/[entryId]/route';
import { GET as listEntriesRoute, POST as createEntryRoute } from '@/app/api/v1/entries/route';
import { server } from '@/mocks/node';
import { setDeps } from '@/server/kb/context';
import { gate, withUsers, type LocalDb } from './local';

const opened = gate();

type Json = {
  id?: string;
  code?: string;
  title?: string;
  content_md?: string;
  version?: number;
  items?: { id?: string; title?: string }[];
  details?: { reason?: string; current_version?: number };
} | null;

type Stored = {
  user_id: string;
  title: string;
  content_md: string | null;
  version: number;
  updated_at: string;
};

type EntryRoute = (
  req: Request,
  ctx: { params: Promise<{ entryId: string }> },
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

async function insertProfile(client: SupabaseClient, userId: string) {
  const session = await client.auth.getSession();
  const email = session.data.session?.user.email;
  if (session.error || !email) raise('user', session.error?.code);
  const inserted = await client.from('profile').insert({
    id: userId,
    email,
    agreed_terms_version: '2026-10-v1',
    agreed_at: new Date().toISOString(),
  });
  if (inserted.error) raise('profile', inserted.error.code);
}

async function insertId(
  client: SupabaseClient,
  table: 'space' | 'category',
  row: Record<string, unknown>,
): Promise<string> {
  const inserted = await client.from(table).insert(row).select('id').single();
  if (inserted.error || !inserted.data?.id) raise(table, inserted.error?.code);
  return inserted.data.id;
}

function request(method: string, path: string, token: string | null, body?: unknown): Request {
  const headers = new Headers();
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function send(res: Promise<Response>): Promise<{ status: number; json: Json; raw: string }> {
  const response = await res;
  const raw = await response.text();
  return { status: response.status, json: raw ? (JSON.parse(raw) as Json) : null, raw };
}

function entryParams(entryId: string) {
  return { params: Promise.resolve({ entryId }) };
}

const listCtx = { params: Promise.resolve({}) };

function create(token: string | null, body: unknown) {
  return send(
    (createEntryRoute as ListRoute)(request('POST', '/api/v1/entries', token, body), listCtx),
  );
}

function readEntry(token: string | null, id: string) {
  return send(
    (getEntryRoute as EntryRoute)(request('GET', `/api/v1/entries/${id}`, token), entryParams(id)),
  );
}

function listEntries(token: string) {
  return send((listEntriesRoute as ListRoute)(request('GET', '/api/v1/entries', token), listCtx));
}

function patch(token: string | null, id: string, body: unknown) {
  return send(
    (patchEntryRoute as EntryRoute)(
      request('PATCH', `/api/v1/entries/${id}`, token, body),
      entryParams(id),
    ),
  );
}

async function stored(admin: SupabaseClient, id: string): Promise<Stored> {
  const row = await admin
    .from('entry')
    .select('user_id,title,content_md,version,updated_at')
    .eq('id', id)
    .maybeSingle();
  if (row.error || !row.data) raise('entry', row.error?.code);
  return row.data as Stored;
}

async function countIn(admin: SupabaseClient, categoryId: string): Promise<number> {
  const rows = await admin
    .from('entry')
    .select('id', { count: 'exact', head: true })
    .eq('category_id', categoryId);
  if (rows.error) raise('count', rows.error.code);
  return rows.count ?? 0;
}

async function maxLogId(admin: SupabaseClient): Promise<number> {
  const row = await admin
    .from('llm_call_log')
    .select('id')
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (row.error) raise('llm_log', row.error.code);
  const id = row.data?.id;
  if (typeof id === 'number') return id;
  if (typeof id === 'string') return Number(id);
  return 0;
}

describe('条目路由真 JWT', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
    setDeps(null);
  });

  it('POST 201，PATCH version+1，旧 version 409 且行不变，B 与伪造 token 不读写 A 的正文', async () => {
    setDeps(null);
    await withUsers(db, async ({ admin, a, b }) => {
      const logFloor = await maxLogId(admin);
      const poison = `不应落库${crypto.randomUUID()}`;
      try {
        await insertProfile(a.client, a.id);
        await insertProfile(b.client, b.id);
        const spaceA = await insertId(a.client, 'space', {
          user_id: a.id,
          name: '甲空间',
          type: 'custom',
        });
        const catA = await insertId(a.client, 'category', {
          user_id: a.id,
          space_id: spaceA,
          name: '甲类',
        });
        const spaceB = await insertId(b.client, 'space', {
          user_id: b.id,
          name: '乙空间',
          type: 'custom',
        });
        const catB = await insertId(b.client, 'category', {
          user_id: b.id,
          space_id: spaceB,
          name: '乙类',
        });
        const tokenA = await bearer(a.client);
        const tokenB = await bearer(b.client);
        const secretA = `甲正文-${crypto.randomUUID()}`;
        const secretB = `乙正文-${crypto.randomUUID()}`;
        const titleA = '甲标题';
        const titleB = '乙标题';

        expect(await countIn(admin, catA)).toBe(0);
        const anon = await create(null, { title: poison, category_id: catA, content_md: secretA });
        expect(anon.status).toBe(401);
        expect(anon.json).toMatchObject({ code: 'UNAUTHORIZED' });
        const forged = await create(`forged.${crypto.randomUUID()}`, {
          title: poison,
          category_id: catA,
          content_md: secretA,
        });
        expect(forged.status).toBe(401);
        expect(forged.json).toMatchObject({ code: 'UNAUTHORIZED' });
        const forgedRead = await readEntry(`forged.${crypto.randomUUID()}`, crypto.randomUUID());
        expect(forgedRead.status).toBe(401);
        expect(forgedRead.json).toMatchObject({ code: 'UNAUTHORIZED' });
        expect(await countIn(admin, catA)).toBe(0);
        const poisonRows = await admin.from('entry').select('id').eq('title', poison);
        if (poisonRows.error) raise('poison', poisonRows.error.code);
        expect(poisonRows.data).toEqual([]);

        const created = await create(tokenA, {
          title: titleA,
          category_id: catA,
          content_md: secretA,
        });
        expect(created.status).toBe(201);
        expect(created.json).toMatchObject({
          title: titleA,
          content_md: secretA,
          version: 1,
          category_id: catA,
          space_id: spaceA,
        });
        const idA = created.json?.id;
        if (!idA) raise('create', created.json?.code);
        expect(await stored(admin, idA)).toMatchObject({
          user_id: a.id,
          title: titleA,
          content_md: secretA,
          version: 1,
        });

        const createdB = await create(tokenB, {
          title: titleB,
          category_id: catB,
          content_md: secretB,
        });
        expect(createdB.status).toBe(201);
        const idB = createdB.json?.id;
        if (!idB) raise('createB', createdB.json?.code);

        const [ownA, ownB, crossBA, crossAB, listA, listB] = await Promise.all([
          readEntry(tokenA, idA),
          readEntry(tokenB, idB),
          readEntry(tokenB, idA),
          readEntry(tokenA, idB),
          listEntries(tokenA),
          listEntries(tokenB),
        ]);
        expect(ownA.status).toBe(200);
        expect(ownA.json).toMatchObject({ id: idA, content_md: secretA, title: titleA });
        expect(ownA.raw).not.toContain(secretB);
        expect(ownB.status).toBe(200);
        expect(ownB.json).toMatchObject({ id: idB, content_md: secretB, title: titleB });
        expect(ownB.raw).not.toContain(secretA);
        expect(crossBA.status).toBe(404);
        expect(crossBA.json).toMatchObject({ code: 'NOT_FOUND' });
        expect(crossBA.raw).not.toContain(secretA);
        expect(crossBA.raw).not.toContain(titleA);
        expect(crossAB.status).toBe(404);
        expect(crossAB.json).toMatchObject({ code: 'NOT_FOUND' });
        expect(crossAB.raw).not.toContain(secretB);
        expect(listA.status).toBe(200);
        expect(listA.json?.items?.map((item) => item.id)).toEqual([idA]);
        expect(listA.json?.items?.[0]).not.toHaveProperty('content_md');
        expect(listA.raw).not.toContain(secretB);
        expect(listB.status).toBe(200);
        expect(listB.json?.items?.map((item) => item.id)).toEqual([idB]);
        expect(listB.raw).not.toContain(secretA);
        expect(listB.raw).not.toContain(titleA);

        const againA = await readEntry(tokenA, idA);
        expect(againA.status).toBe(200);
        expect(againA.json?.content_md).toBe(secretA);

        const saved = await patch(tokenA, idA, {
          version: 1,
          title: '甲再改',
          content_md: secretA,
        });
        expect(saved.status).toBe(200);
        expect(saved.json).toMatchObject({
          id: idA,
          version: 2,
          title: '甲再改',
          content_md: secretA,
        });
        const kept = await stored(admin, idA);
        expect(kept).toMatchObject({
          user_id: a.id,
          title: '甲再改',
          content_md: secretA,
          version: 2,
        });

        const clashTitle = `旧版${crypto.randomUUID()}`;
        const clash = await patch(tokenA, idA, {
          version: 1,
          title: clashTitle,
          content_md: secretA,
        });
        expect(clash.status).toBe(409);
        expect(clash.json).toMatchObject({
          code: 'STATE_CONFLICT',
          details: { reason: 'version_conflict', current_version: 2 },
        });
        expect(await stored(admin, idA)).toEqual(kept);

        const stolen = await patch(tokenB, idA, {
          version: 2,
          title: '乙改甲',
          content_md: secretB,
        });
        expect(stolen.status).toBe(404);
        expect(stolen.json).toMatchObject({ code: 'NOT_FOUND' });
        expect(stolen.raw).not.toContain(secretA);
        expect(await stored(admin, idA)).toEqual(kept);
        expect(await stored(admin, idB)).toMatchObject({
          user_id: b.id,
          title: titleB,
          content_md: secretB,
          version: 1,
        });
      } finally {
        await admin.from('entry').delete().eq('title', poison);
        await admin.from('event').delete().eq('user_id', a.id);
        await admin.from('event').delete().eq('user_id', b.id);
        await admin.from('llm_call_log').delete().eq('user_id', a.id);
        await admin.from('llm_call_log').delete().eq('user_id', b.id);
        const fresh = await admin
          .from('llm_call_log')
          .select('id,scene,user_id')
          .gt('id', logFloor);
        if (fresh.error) raise('llm_log', fresh.error.code);
        const ids = (fresh.data ?? [])
          .filter((row) => row.user_id == null && row.scene === 'embedding')
          .map((row) => row.id as number);
        if (ids.length > 0 && ids.length <= 8) {
          const removed = await admin.from('llm_call_log').delete().in('id', ids);
          if (removed.error) raise('llm_log', removed.error.code);
        }
        setDeps(null);
      }
    });
  }, 90_000);
});
