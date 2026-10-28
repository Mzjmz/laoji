/**
 * AC-04-1 / AC-04-3 路由层：POST /spaces 的响应体。
 * 不重复 svc-spaces 的服务层 CONFLICT_NAME_EXISTS / LIMIT_EXCEEDED，
 * 也不重复 routes-content 只看同名 status 409。
 * 上限按 PRD F04：每人 20 个空间，系统读书空间计入。文案只用附录 F 的 space.limit。
 */
import { describe, expect, it } from 'vitest';
import * as spR from '@/app/api/v1/spaces/[spaceId]/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { OTHER, UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const SPACE_LIMIT = 20;

function postSpace(name: string) {
  return call(spsR.POST, 'POST', { body: { name } });
}

async function createMany(count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const r = await postSpace(`空间${i}`);
    expect(r.status, `空间${i}`).toBe(201);
    ids.push((r.body as { id: string }).id);
  }
  return ids;
}

async function seedReading() {
  return st.repo.insertSpace({
    user_id: UID,
    name: '读书',
    type: 'reading',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: true,
  });
}

describe('POST /spaces 同名与上限', () => {
  it('AC-04-1 同名 POST /spaces 的 409 响应体 code 为 CONFLICT_NAME_EXISTS', async () => {
    expect((await postSpace('数据仓库')).status).toBe(201);
    const again = await postSpace('数据仓库');
    expect(again).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT_NAME_EXISTS' },
    });
    expect(again.body).not.toHaveProperty('details');
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(1);
  });

  it('AC-04-1 空白被 trim 后与已有空间同名，409 响应体 code 为 CONFLICT_NAME_EXISTS', async () => {
    expect((await postSpace('数据仓库')).status).toBe(201);
    const again = await postSpace('  数据仓库  ');
    expect(again).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT_NAME_EXISTS' },
    });
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(1);
  });

  it('AC-04-1 其他用户已有同名空间时，本人 POST /spaces 仍返回 201', async () => {
    await st.repo.insertSpace({
      user_id: OTHER,
      name: '数据仓库',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    });
    const mine = await postSpace('数据仓库');
    expect(mine).toMatchObject({ status: 201, body: { name: '数据仓库', is_system: false } });
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(1);
  });

  it('AC-04-3 第 21 个空间 POST /spaces 返回 409，响应体 code 与 details 为 space 上限 20', async () => {
    await createMany(SPACE_LIMIT);
    const denied = await postSpace('第二十一');
    expect(denied).toMatchObject({
      status: 409,
      body: {
        code: 'LIMIT_EXCEEDED',
        message: '已达到 20 个空间上限',
        details: { resource: 'space', limit: 20 },
      },
    });
    expect(denied.body?.details).toEqual({ resource: 'space', limit: 20 });
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(SPACE_LIMIT);
  });

  it('AC-04-3 系统读书空间计入 20 个上限，第 19 个自定义空间成功，再新建被拒绝', async () => {
    await seedReading();
    await createMany(SPACE_LIMIT - 1);
    const list = await call(spsR.GET, 'GET');
    expect(list.body).toHaveLength(SPACE_LIMIT);
    expect(list.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: '读书', type: 'reading', is_system: true }),
      ]),
    );
    const denied = await postSpace('再来一个');
    expect(denied).toMatchObject({
      status: 409,
      body: {
        code: 'LIMIT_EXCEEDED',
        message: '已达到 20 个空间上限',
        details: { resource: 'space', limit: 20 },
      },
    });
    expect(denied.body?.details).toEqual({ resource: 'space', limit: 20 });
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(SPACE_LIMIT);
  });

  it('AC-04-1 AC-04-3 软删除后同名可再 POST，活空间仍以 20 为上限', async () => {
    const first = await postSpace('数据仓库');
    expect(first.status).toBe(201);
    const spaceId = (first.body as { id: string }).id;
    await createMany(SPACE_LIMIT - 1);
    await call(spR.DELETE, 'DELETE', {
      params: { spaceId },
      body: { confirm_name: '数据仓库' },
    });
    const again = await postSpace('数据仓库');
    expect(again).toMatchObject({ status: 201, body: { name: '数据仓库', is_system: false } });
    const denied = await postSpace('超出');
    expect(denied).toMatchObject({
      status: 409,
      body: {
        code: 'LIMIT_EXCEEDED',
        details: { resource: 'space', limit: 20 },
      },
    });
    expect((await call(spsR.GET, 'GET')).body).toHaveLength(SPACE_LIMIT);
  });
});
