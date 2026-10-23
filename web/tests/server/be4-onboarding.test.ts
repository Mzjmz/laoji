import { beforeEach, describe, expect, it } from 'vitest';
import * as onboarding from '@/app/api/v1/me/onboarding/route';
import * as cats from '@/app/api/v1/spaces/[spaceId]/categories/route';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { U1, call, setup } from './l3-helpers';

let repo: MemoryRepo;
beforeEach(() => {
  repo = setup();
  repo.profiles.get(U1)!.onboarded = false;
});

describe('BE-4 POST /me/onboarding（F03）', () => {
  it('AC-03-3 选 3 个岗位：读书 + 3 个岗位空间，默认分类数 8/7/7，profile 置 onboarded', async () => {
    const r = await call(onboarding.POST, 'POST', {
      body: { roles: ['bigdata', 'data_dev', 'dw'] },
    });
    expect(r.status).toBe(200);
    expect(
      r.body!.map((s: { name: string; type: string; is_system: boolean }) => [
        s.name,
        s.type,
        s.is_system,
      ]),
    ).toEqual([
      ['读书', 'reading', true],
      ['大数据开发', 'role', false],
      ['数据开发', 'role', false],
      ['数据仓库', 'role', false],
    ]);
    const counts = [];
    for (const s of r.body!.slice(1))
      counts.push((await call(cats.GET, 'GET', { params: { spaceId: s.id } })).body!.length);
    expect(counts).toEqual([8, 7, 7]);
    expect(r.body![3].role_key).toBe('dw');
    expect(repo.profiles.get(U1)).toMatchObject({
      onboarded: true,
      target_roles: ['bigdata', 'data_dev', 'dw'],
    });
  });
  it('跳过（空数组）只建读书空间', async () => {
    const r = await call(onboarding.POST, 'POST', { body: { roles: [] } });
    expect(r.body!.map((s: { name: string }) => s.name)).toEqual(['读书']);
  });
  it('重复角色去重；非法角色 / 缺 roles 400', async () => {
    expect((await call(onboarding.POST, 'POST', { body: { roles: ['pm'] } })).status).toBe(400);
    expect((await call(onboarding.POST, 'POST', { body: {} })).status).toBe(400);
    const r = await call(onboarding.POST, 'POST', { body: { roles: ['dw', 'dw'] } });
    expect(r.body).toHaveLength(2);
  });
  it('已引导再提交 409 STATE_CONFLICT already_onboarded，不重复建空间', async () => {
    await call(onboarding.POST, 'POST', { body: { roles: ['dw'] } });
    const r = await call(onboarding.POST, 'POST', { body: { roles: ['bigdata'] } });
    expect([r.status, r.body!.error.code, r.body!.error.details]).toEqual([
      409,
      'STATE_CONFLICT',
      { reason: 'already_onboarded' },
    ]);
    expect(repo.spaces).toHaveLength(2);
  });
  it('未登录 401', async () => {
    expect((await call(onboarding.POST, 'POST', { user: null, body: { roles: [] } })).status).toBe(
      401,
    );
  });
});
