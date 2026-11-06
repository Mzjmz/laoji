/** T58-02：POST /me/onboarding 的 409 reason 与 roles 校验与服务端一致。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { findRoleTemplate } from '@/lib/auth/role-templates';
import { MOCK_OTP, mockAuth } from '@/mocks/fe-b-auth';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';

type Json = {
  code?: string;
  details?: Record<string, unknown>;
  onboarded?: boolean;
  target_roles?: string[];
};

type SpaceJson = {
  id?: string;
  name?: string;
  type?: string;
  role_key?: string | null;
  is_system?: boolean;
};

const call = async (method: string, path: string, init?: { json?: unknown; raw?: string }) => {
  const hasRaw = init?.raw !== undefined;
  const hasJson = init?.json !== undefined;
  const res = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: hasRaw || hasJson ? { 'content-type': 'application/json' } : undefined,
    body: hasRaw ? init.raw : hasJson ? JSON.stringify(init.json) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    json: (text ? JSON.parse(text) : null) as Json | SpaceJson[] | null,
  };
};

const expectValidation = (
  res: { status: number; json: Json | SpaceJson[] | null },
  details: Record<string, unknown>,
) => {
  expect(res.status).toBe(400);
  expect(res.json).toMatchObject({ code: 'VALIDATION_ERROR', details });
};

const expectConflict = (res: { status: number; json: Json | SpaceJson[] | null }) => {
  expect(res.status).toBe(409);
  expect(res.json).toMatchObject({
    code: 'STATE_CONFLICT',
    details: { reason: 'already_onboarded' },
  });
};

async function login(email: string) {
  const otp = await call('POST', '/auth/otp', {
    json: { email, agreed_terms_version: 'v1' },
  });
  expect(otp.status).toBe(204);
  const verified = await call('POST', '/auth/verify', {
    json: { email, code: MOCK_OTP, agreed_terms_version: 'v1' },
  });
  expect(verified.status).toBe(200);
}

function spaceSnapshot() {
  return mockKnowledge.state.spaces.map((s) => [s.id, s.name, s.type, s.is_system]);
}

function categorySnapshot() {
  return mockKnowledge.state.categories.map((c) => [c.id, c.space_id, c.name]);
}

beforeEach(() => {
  mockAuth.reset();
  mockKnowledge.reset();
});

describe('POST /me/onboarding 校验与重复提交', () => {
  it('未登录是 401，不按 body 校验', async () => {
    const before = spaceSnapshot();
    const res = await call('POST', '/me/onboarding', { json: { roles: 'dw' } });
    expect(res.status).toBe(401);
    expect(res.json).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(spaceSnapshot()).toEqual(before);
  });

  it('roles 不是数组为 400 must_be_array，不标记已引导，种子空间还在', async () => {
    await login('new@example.com');
    const before = spaceSnapshot();
    const bodies: unknown[] = [
      {},
      { roles: null },
      { roles: 'dw' },
      { roles: 1 },
      { roles: { key: 'dw' } },
    ];
    for (const json of bodies) {
      expectValidation(await call('POST', '/me/onboarding', { json }), {
        field: 'roles',
        reason: 'must_be_array',
      });
    }
    expect(mockAuth.user('new@example.com')).toEqual({ onboarded: false, roles: [] });
    expect(spaceSnapshot()).toEqual(before);
  });

  it('非法枚举带 roles[i] 与 invalid_enum，第一处非法即返回', async () => {
    await login('new@example.com');
    const before = spaceSnapshot();
    const cases: { roles: unknown[]; field: string }[] = [
      { roles: ['pm'], field: 'roles[0]' },
      { roles: ['dw', 'pm'], field: 'roles[1]' },
      { roles: ['dw', 1], field: 'roles[1]' },
      { roles: [null], field: 'roles[0]' },
      { roles: [' dw '], field: 'roles[0]' },
    ];
    for (const row of cases) {
      expectValidation(await call('POST', '/me/onboarding', { json: { roles: row.roles } }), {
        field: row.field,
        reason: 'invalid_enum',
      });
    }
    expect(mockAuth.user('new@example.com')?.onboarded).toBe(false);
    expect(spaceSnapshot()).toEqual(before);
  });

  it('空体、坏 JSON、非对象与 readJson、asObject 一致', async () => {
    await login('new@example.com');
    expectValidation(await call('POST', '/me/onboarding', { raw: '   ' }), {
      field: 'body',
      reason: 'required',
    });
    expectValidation(await call('POST', '/me/onboarding', { raw: '{' }), {
      field: 'body',
      reason: 'invalid_json',
    });
    expectValidation(await call('POST', '/me/onboarding', { json: null }), {
      field: 'body',
      reason: 'must_be_object',
    });
    expectValidation(await call('POST', '/me/onboarding', { json: [] }), {
      field: 'body',
      reason: 'must_be_object',
    });
    expectValidation(await call('POST', '/me/onboarding', { json: 'dw' }), {
      field: 'body',
      reason: 'must_be_object',
    });
    expect(mockAuth.user('new@example.com')?.onboarded).toBe(false);
  });

  it('空数组跳过只建读书空间，没有分类', async () => {
    await login('new@example.com');
    const res = await call('POST', '/me/onboarding', { json: { roles: [] } });
    expect(res.status).toBe(200);
    const spaces = res.json as SpaceJson[];
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({
      name: '读书',
      type: 'reading',
      role_key: null,
      is_system: true,
    });
    expect(mockKnowledge.state.categories).toEqual([]);
    expect(mockKnowledge.state.spaces.map((s) => s.name)).toEqual(['读书']);
    expect(mockAuth.user('new@example.com')).toEqual({ onboarded: true, roles: [] });
    const me = await call('GET', '/me');
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ onboarded: true, target_roles: [] });
  });

  it('重复岗位去重；再次提交 409 already_onboarded，空间与分类不变', async () => {
    await login('new@example.com');
    const dw = findRoleTemplate('dw');
    const bigdata = findRoleTemplate('bigdata');
    if (!dw || !bigdata) throw new Error('role template missing');

    const first = await call('POST', '/me/onboarding', {
      json: { roles: ['dw', 'dw', 'bigdata'] },
    });
    expect(first.status).toBe(200);
    const spaces = first.json as SpaceJson[];
    expect(spaces.map((s) => s.name)).toEqual(['数据仓库', '大数据开发', '读书']);
    expect(spaces.map((s) => s.type)).toEqual(['role', 'role', 'reading']);
    const roleDw = spaces[0]!;
    const roleBig = spaces[1]!;
    const reading = spaces[2]!;
    expect(
      mockKnowledge.state.categories.filter((c) => c.space_id === roleDw.id).map((c) => c.name),
    ).toEqual([...dw.categories]);
    expect(
      mockKnowledge.state.categories.filter((c) => c.space_id === roleBig.id).map((c) => c.name),
    ).toEqual([...bigdata.categories]);
    expect(mockKnowledge.state.categories.filter((c) => c.space_id === reading.id)).toEqual([]);
    expect(mockAuth.user('new@example.com')?.roles).toEqual(['dw', 'bigdata']);

    const spacesBefore = spaceSnapshot();
    const categoriesBefore = categorySnapshot();
    expectConflict(await call('POST', '/me/onboarding', { json: { roles: ['dw'] } }));
    expectConflict(await call('POST', '/me/onboarding', { json: { roles: [] } }));
    expectValidation(await call('POST', '/me/onboarding', { json: { roles: 'dw' } }), {
      field: 'roles',
      reason: 'must_be_array',
    });
    expect(spaceSnapshot()).toEqual(spacesBefore);
    expect(categorySnapshot()).toEqual(categoriesBefore);
    expect(mockAuth.user('new@example.com')).toMatchObject({
      onboarded: true,
      roles: ['dw', 'bigdata'],
    });
  });

  it('已引导的老用户第一次提交也是 409，种子空间不被换成读书空间', async () => {
    await login('old@example.com');
    const before = spaceSnapshot();
    expect(before.map((row) => row[1])).toEqual(['数据开发']);
    expectValidation(await call('POST', '/me/onboarding', { json: { roles: ['pm'] } }), {
      field: 'roles[0]',
      reason: 'invalid_enum',
    });
    expect(spaceSnapshot()).toEqual(before);
    expectConflict(await call('POST', '/me/onboarding', { json: { roles: [] } }));
    expect(spaceSnapshot()).toEqual(before);
    expect(mockAuth.user('old@example.com')).toEqual({ onboarded: true, roles: ['dw'] });
  });
});
