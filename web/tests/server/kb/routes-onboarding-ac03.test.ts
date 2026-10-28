/**
 * Q15-09：POST /me/onboarding 路由（内存 Repo，不调用真实模型）。
 * 只选数据仓库：1 个岗位空间 + 模板 7 个分类 + 系统读书空间。
 * 重复提交按已有契约返回 409，且不新增空间或分类（幂等）。
 * 跳过只留下读书空间。
 */
import { describe, expect, it } from 'vitest';
import * as meR from '@/app/api/v1/me/route';
import * as onbR from '@/app/api/v1/me/onboarding/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { roleTemplate } from '@/server/kb/role-templates';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const DW = roleTemplate('dw');
if (!DW) throw new Error('dw template missing');

type SpaceBody = {
  id: string;
  name: string;
  type: string;
  role_key: string | null;
  is_system: boolean;
};

type CatBody = { id: string; space_id: string; name: string };

function liveSpaces() {
  return st.repo.spaces.filter((s) => s.user_id === UID && !s.deleted_at);
}

function liveCategories() {
  return st.repo.categories.filter((c) => c.user_id === UID && !c.deleted_at);
}

async function postOnboarding(roles: string[]) {
  return call(onbR.POST, 'POST', { body: { roles } });
}

async function listSpaces() {
  const r = await call(spsR.GET, 'GET');
  expect(r.status).toBe(200);
  return r.body as unknown as SpaceBody[];
}

async function listCategories(spaceId: string) {
  const r = await call(catsR.GET, 'GET', { params: { spaceId } });
  expect(r.status).toBe(200);
  return r.body as unknown as CatBody[];
}

describe('POST /me/onboarding', () => {
  it('AC-03-1 只选数据仓库：1 个岗位空间、7 个模板分类和系统读书空间', async () => {
    expect(DW.name).toBe('数据仓库');
    expect(DW.categories).toHaveLength(7);

    const r = await postOnboarding(['dw']);
    expect(r.status).toBe(200);
    const spaces = r.body as unknown as SpaceBody[];
    const role = spaces.filter((s) => s.type === 'role');
    const reading = spaces.filter((s) => s.type === 'reading');
    expect(spaces).toHaveLength(2);
    expect(role).toHaveLength(1);
    expect(reading).toHaveLength(1);
    expect(role[0]).toMatchObject({
      name: DW.name,
      role_key: 'dw',
      is_system: false,
    });
    expect(reading[0]).toMatchObject({
      name: '读书',
      role_key: null,
      is_system: true,
    });

    const cats = await listCategories(role[0]!.id);
    expect(cats.map((c) => c.name)).toEqual([...DW.categories]);
    expect(cats.every((c) => c.space_id === role[0]!.id)).toBe(true);
    expect(await listCategories(reading[0]!.id)).toEqual([]);
    expect((await listSpaces()).map((s) => s.id)).toEqual(spaces.map((s) => s.id));
    expect(liveSpaces()).toHaveLength(2);
    expect(liveCategories()).toHaveLength(7);
    expect(st.repo.profiles.get(UID)?.target_roles).toEqual(['dw']);
  });

  it('AC-03-1 重复提交幂等：409 且空间与分类不新增', async () => {
    const first = await postOnboarding(['dw']);
    const spaces = first.body as unknown as SpaceBody[];
    const role = spaces.find((s) => s.role_key === 'dw');
    expect(role).toBeTruthy();
    const before = await listCategories(role!.id);
    expect(before.map((c) => c.name)).toEqual([...DW.categories]);

    const again = await postOnboarding(['dw']);
    expect(again).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'already_onboarded' } },
    });

    const listed = await listSpaces();
    expect(listed.map((s) => [s.id, s.name, s.type, s.is_system])).toEqual(
      spaces.map((s) => [s.id, s.name, s.type, s.is_system]),
    );
    const after = await listCategories(role!.id);
    expect(after.map((c) => [c.id, c.name])).toEqual(before.map((c) => [c.id, c.name]));
    expect(liveSpaces()).toHaveLength(2);
    expect(liveCategories()).toHaveLength(7);
  });

  it('AC-03-2 跳过只留下读书空间', async () => {
    const r = await postOnboarding([]);
    expect(r.status).toBe(200);
    const spaces = r.body as unknown as SpaceBody[];
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({
      name: '读书',
      type: 'reading',
      role_key: null,
      is_system: true,
    });
    expect(await listCategories(spaces[0]!.id)).toEqual([]);
    expect(await listSpaces()).toEqual(spaces);
    expect(liveSpaces()).toHaveLength(1);
    expect(liveCategories()).toHaveLength(0);
    const me = await call(meR.GET, 'GET');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ onboarded: true, target_roles: [] });
  });
});
