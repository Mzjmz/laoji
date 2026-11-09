import { describe, expect, it } from 'vitest';
import * as entsR from '@/app/api/v1/entries/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { call, installMemDeps } from './route-helpers';

/**
 * AC-G-11 还缺的三条边界。当前 main 的校验码：
 * tags / key_points 第 11 个是 400 VALIDATION_ERROR，reason=max_items_10（strArray）。
 * 第 51 个分类是 409 LIMIT_EXCEEDED，details.resource=category、limit=50，文案 key=category.limit。
 * 详解 20001、要点 101 字、作者 51 字已在 validation-resource.test.ts，这里不重复。
 */
installMemDeps();

type Body = Record<string, unknown>;

async function seedSpace(name = 'S') {
  const space = await call(spsR.POST, 'POST', { body: { name } });
  expect(space.status).toBe(201);
  return (space.body as Body).id as string;
}

async function seedCategory() {
  const spaceId = await seedSpace();
  const cat = await call(catsR.POST, 'POST', {
    params: { spaceId },
    body: { name: 'A' },
  });
  expect(cat.status).toBe(201);
  return (cat.body as Body).id as string;
}

function postEntry(categoryId: string, extra: Body) {
  return call(entsR.POST, 'POST', { body: { title: 't', category_id: categoryId, ...extra } });
}

async function entryCount() {
  const listed = await call(entsR.GET, 'GET', { path: '/?limit=50' });
  return (listed.body?.items as unknown[]).length;
}

describe('AC-G-11 标签、要点、分类上限', () => {
  it('AC-G-11 第 11 个标签 400，reason=max_items_10', async () => {
    const categoryId = await seedCategory();
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
    const ok = await postEntry(categoryId, { tags: ten });
    expect(ok.status).toBe(201);
    expect(ok.body?.tags).toEqual(ten);
    expect(await entryCount()).toBe(1);

    const denied = await postEntry(categoryId, {
      tags: Array.from({ length: 11 }, (_, i) => `t${i}`),
    });
    expect(denied.status).toBe(400);
    expect(denied.body?.code).toBe('VALIDATION_ERROR');
    expect(denied.body?.details).toEqual({ field: 'tags', reason: 'max_items_10' });
    expect(await entryCount()).toBe(1);
  });

  it('AC-G-11 第 11 条要点 400，reason=max_items_10', async () => {
    const categoryId = await seedCategory();
    const ten = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const ok = await postEntry(categoryId, { key_points: ten });
    expect(ok.status).toBe(201);
    expect(ok.body?.key_points).toEqual(ten);
    expect(await entryCount()).toBe(1);

    const denied = await postEntry(categoryId, {
      key_points: Array.from({ length: 11 }, (_, i) => `p${i}`),
    });
    expect(denied.status).toBe(400);
    expect(denied.body?.code).toBe('VALIDATION_ERROR');
    expect(denied.body?.details).toEqual({ field: 'key_points', reason: 'max_items_10' });
    expect(await entryCount()).toBe(1);
  });

  it('AC-G-11 第 51 个分类 409，文案 key 为 category.limit', async () => {
    const spaceId = await seedSpace('满');
    for (let i = 0; i < 50; i += 1) {
      const created = await call(catsR.POST, 'POST', {
        params: { spaceId },
        body: { name: `类${i}` },
      });
      expect(created.status, `类${i}`).toBe(201);
    }

    const denied = await call(catsR.POST, 'POST', {
      params: { spaceId },
      body: { name: '再来' },
    });
    expect(denied).toMatchObject({
      status: 409,
      body: {
        code: 'LIMIT_EXCEEDED',
        message: '每个空间最多 50 个分类',
        details: { resource: 'category', limit: 50 },
      },
    });
    expect(resolveError(denied.body as ApiErrorBody).key).toBe('category.limit');
    const listed = await call(catsR.GET, 'GET', { params: { spaceId } });
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(50);

    const otherId = await seedSpace('别的空间');
    const other = await call(catsR.POST, 'POST', {
      params: { spaceId: otherId },
      body: { name: '甲' },
    });
    expect(other.status).toBe(201);
    expect(other.body).toMatchObject({ name: '甲' });
  });
});
