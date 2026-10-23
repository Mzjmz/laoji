import { describe, expect, it } from 'vitest';
import * as catR from '@/app/api/v1/categories/[categoryId]/route';
import * as entR from '@/app/api/v1/entries/[entryId]/route';
import * as entsR from '@/app/api/v1/entries/route';
import * as orderR from '@/app/api/v1/spaces/[spaceId]/categories/order/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spR from '@/app/api/v1/spaces/[spaceId]/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
type B = Record<string, unknown>;

async function seed() {
  const sp = (await call(spsR.POST, 'POST', { body: { name: 'S' } })).body as B;
  const spaceId = sp.id as string;
  const mk = async (name: string) =>
    ((await call(catsR.POST, 'POST', { params: { spaceId }, body: { name } })).body as B)
      .id as string;
  return { spaceId, a: await mk('A'), b: await mk('B') };
}

describe('鉴权与错误体', () => {
  it('无 token 401，错误体扁平 {code, message, request_id}', async () => {
    const r = await call(spsR.GET, 'GET', { token: null });
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(r.body).not.toHaveProperty('error');
    expect(typeof r.body?.request_id).toBe('string');
    expect(r.headers.get('x-request-id')).toBe(r.body?.request_id);
  });
  it('禁用账号 403 ACCOUNT_DISABLED', async () => {
    st.repo.profiles.forEach((p) => (p.status = 'disabled'));
    expect((await call(spsR.GET, 'GET')).body).toMatchObject({ code: 'ACCOUNT_DISABLED' });
  });
  it('非法 JSON 400', async () => {
    const req = new Request('http://x/', {
      method: 'POST',
      headers: { authorization: 'Bearer tok-u1' },
      body: '{',
    });
    const res = await spsR.POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(400);
  });
});

describe('spaces / categories', () => {
  it('创建 201、列表、重名 409、改名、删除 204', async () => {
    const { spaceId } = await seed();
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(1);
    expect((await call(spsR.POST, 'POST', { body: { name: 'S' } })).status).toBe(409);
    const p = await call(spR.PATCH, 'PATCH', { params: { spaceId }, body: { name: 'S1' } });
    expect(p.body).toMatchObject({ name: 'S1' });
    const d = await call(spR.DELETE, 'DELETE', {
      params: { spaceId },
      body: { confirm_name: 'S1' },
    });
    expect(d.status).toBe(204);
  });
  it('分类：列表、排序 204、删除带词条需 mode（409）、move 后 204', async () => {
    const { spaceId, a, b } = await seed();
    expect((await call(catsR.GET, 'GET', { params: { spaceId } })).body).toHaveLength(2);
    const o = await call(orderR.PUT, 'PUT', {
      params: { spaceId },
      body: { category_ids: [b, a] },
    });
    expect(o.status).toBe(204);
    await call(entsR.POST, 'POST', { body: { title: 't', category_id: a } });
    const d1 = await call(catR.DELETE, 'DELETE', { params: { categoryId: a } });
    expect(d1).toMatchObject({ status: 409, body: { details: { reason: 'mode_required' } } });
    const d2 = await call(catR.DELETE, 'DELETE', {
      params: { categoryId: a },
      body: { mode: 'move', target_category_id: b },
    });
    expect(d2.status).toBe(204);
    const r = await call(catR.PATCH, 'PATCH', { params: { categoryId: b }, body: { name: 'B2' } });
    expect(r.body).toMatchObject({ name: 'B2', entry_count: 1 });
  });
  it('他人 / 非 uuid 的 spaceId → 404 / 400', async () => {
    expect(
      (await call(spR.PATCH, 'PATCH', { params: { spaceId: 'x' }, body: { name: 'n' } })).status,
    ).toBe(400);
    const nope = '33333333-3333-4333-8333-333333333333';
    expect((await call(catsR.GET, 'GET', { params: { spaceId: nope } })).status).toBe(404);
  });
});

describe('entries', () => {
  it('创建 201 → 列表（无 content_md）→ 详情 → 乐观锁 409 → 删除 204 → 404', async () => {
    const { a } = await seed();
    const c = await call(entsR.POST, 'POST', {
      body: { title: 't', category_id: a, content_md: '**x**' },
    });
    expect(c.status).toBe(201);
    const entryId = (c.body as B).id as string;
    const l = await call(entsR.GET, 'GET', { path: '/?limit=10' });
    expect((l.body?.items as B[])[0]).not.toHaveProperty('content_md');
    expect((await call(entR.GET, 'GET', { params: { entryId } })).body).toMatchObject({
      content_md: '**x**',
    });
    expect(
      (await call(entR.PATCH, 'PATCH', { params: { entryId }, body: { version: 1, title: 'u' } }))
        .status,
    ).toBe(200);
    const conflict = await call(entR.PATCH, 'PATCH', {
      params: { entryId },
      body: { version: 1, title: 'v' },
    });
    expect(conflict).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'version_conflict', current_version: 2 } },
    });
    expect((await call(entR.DELETE, 'DELETE', { params: { entryId } })).status).toBe(204);
    expect((await call(entR.GET, 'GET', { params: { entryId } })).status).toBe(404);
  });
  it('entries_max 命中 → 409 LIMIT_EXCEEDED', async () => {
    const { a } = await seed();
    st.repo.entriesMax = 1;
    await call(entsR.POST, 'POST', { body: { title: 't', category_id: a } });
    const r = await call(entsR.POST, 'POST', { body: { title: 't2', category_id: a } });
    expect(r).toMatchObject({
      status: 409,
      body: { code: 'LIMIT_EXCEEDED', details: { resource: 'entry', limit: 1 } },
    });
  });
});
