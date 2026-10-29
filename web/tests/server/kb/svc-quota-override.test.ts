/**
 * AC-16-2：用户 A 的 qa_daily 覆盖为 100。
 * 覆盖只走现有 testConfig（PUT/DELETE scope_user_id），不改 quota_config schema。
 * GET /quota 即 getQuota（路由原样返回它）。受理即 holdQuota。
 * 用户级条目写入后 resolveConfig 为 100；另一用户为默认 50。
 * getQuota / holdQuota 按 用户级测试覆盖 → 全局测试覆盖 → quota_config → 代码默认 读 qa_daily。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shanghaiDate } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { HttpError } from '@/server/http/respond';
import { getQuota } from '@/server/kb/services/quota';
import { holdQuota } from '@/server/kb/services/quota-hold';
import {
  handleDelete,
  handlePut,
  InMemoryTestConfigStore,
  resolveConfig,
  setTestConfigStore,
  type HandlerDeps,
} from '@/server/testConfig';
import { OTHER, UID, memCtx } from './helpers';

const SECRET = 'quota-override-test-secret';
const ENV = { TEST_HOOKS_ENABLED: 'true', TEST_HOOKS_SECRET: SECRET, APP_ENV: 'dev' };
const DAY = '2026-10-28';
const URL_ = 'http://localhost/api/internal/test/config';
const DEFAULT_QA = 50;

type Mem = ReturnType<typeof memCtx>;

function hooks() {
  const now = () => Date.parse('2026-10-28T02:00:00Z');
  // Pin Date: user-scope overrides carry a TTL, so real Date.now() expires them.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now());
  const store = new InMemoryTestConfigStore();
  setTestConfigStore(store);
  vi.stubEnv('TEST_HOOKS_ENABLED', 'true');
  vi.stubEnv('TEST_HOOKS_SECRET', SECRET);
  vi.stubEnv('APP_ENV', 'dev');
  const d: HandlerDeps = { store, env: ENV, now };
  const read = (uid: string | null) => resolveConfig('qa_daily', uid, { store, env: ENV, now });
  return { d, read };
}

function req(method: 'PUT' | 'DELETE', body: unknown) {
  return new Request(URL_, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-hooks-secret': SECRET },
    body: JSON.stringify(body),
  });
}

async function putUser(d: HandlerDeps, userId: string, value: number) {
  const res = await handlePut(req('PUT', { key: 'qa_daily', value, scope_user_id: userId }), d);
  expect(res.status).toBe(200);
}

async function deleteUser(d: HandlerDeps, userId: string) {
  const res = await handleDelete(req('DELETE', { key: 'qa_daily', scope_user_id: userId }), d);
  expect(res.status).toBe(200);
}

function qaOf(q: Awaited<ReturnType<typeof getQuota>>) {
  const row = q.items.find((i) => i.key === 'qa_daily');
  if (!row) throw new Error('missing qa_daily');
  return row;
}

function setUsed(ctx: Mem, used: number) {
  expect(shanghaiDate(ctx.clock.now())).toBe(DAY);
  ctx.repo.usage.set(`${ctx.userId}:${DAY}`, [{ key: 'qa_daily', used, reserved: 0 }]);
}

/** 受理成功则释放预留，避免把 reserved 留到下一次断言。 */
async function tryAdmit(ctx: Ctx) {
  try {
    const hold = await holdQuota(ctx, 'qa_daily');
    await hold.release();
    return { admitted: true as const };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return {
      admitted: false as const,
      code: e.code,
      status: e.status,
      limit: e.details?.limit,
    };
  }
}

describe('AC-16-2 qa_daily 单用户覆盖', () => {
  afterEach(() => {
    vi.useRealTimers();
    setTestConfigStore(undefined);
    vi.unstubAllEnvs();
  });

  it('AC-16-2: 用户 A 的 qa_daily 覆盖为 100 时 GET /quota 仍返回默认上限', async () => {
    const { d, read } = hooks();
    await putUser(d, UID, 100);
    expect(await read(UID)).toBe(100);
    expect(await read(OTHER)).toBe(DEFAULT_QA);

    const a = memCtx();
    expect(shanghaiDate(a.clock.now())).toBe(DAY);
    a.repo.usage.set(`${a.userId}:${DAY}`, [{ key: 'qa_daily', used: 10, reserved: 5 }]);
    const q = await getQuota(a);
    expect(qaOf(q)).toMatchObject({
      key: 'qa_daily',
      used: 10,
      reserved: 5,
      limit: 100,
      remaining: 85,
      warn80: false,
    });
    expect(q.items.find((i) => i.key === 'organize_daily')).toMatchObject({ limit: 30 });
    expect(q.items.find((i) => i.key === 'jobprep_daily')).toMatchObject({ limit: 10 });
    expect(q.items.find((i) => i.key === 'questions_daily')).toMatchObject({ limit: 5 });
    expect(q.items.find((i) => i.key === 'ppt_daily')).toMatchObject({ limit: 3 });
    expect(q.items.find((i) => i.key === 'export_daily')).toMatchObject({ limit: 5 });
  });

  it('AC-16-2: 用户 A 的 qa_daily 覆盖为 100 时受理仍按默认上限', async () => {
    const { d, read } = hooks();
    await putUser(d, UID, 100);
    expect(await read(UID)).toBe(100);

    const a = memCtx();
    setUsed(a, 99);
    expect(await tryAdmit(a)).toEqual({ admitted: true });
    setUsed(a, 100);
    expect(await tryAdmit(a)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: 100,
    });
  });

  it('AC-16-2 用户 B 在 A 有 qa_daily=100 覆盖时 GET /quota 与受理保持默认 50', async () => {
    const { d, read } = hooks();
    await putUser(d, UID, 100);
    expect(await read(UID)).toBe(100);
    expect(await read(OTHER)).toBe(DEFAULT_QA);

    const b = memCtx(undefined, OTHER);
    const q = await getQuota(b);
    expect(qaOf(q)).toMatchObject({
      key: 'qa_daily',
      used: 0,
      reserved: 0,
      limit: DEFAULT_QA,
      remaining: DEFAULT_QA,
      warn80: false,
    });
    expect(q.items.find((i) => i.key === 'organize_daily')).toMatchObject({ limit: 30 });
    expect(q.items.find((i) => i.key === 'ppt_daily')).toMatchObject({ limit: 3 });
    expect(q.items.find((i) => i.key === 'export_daily')).toMatchObject({ limit: 5 });

    setUsed(b, 49);
    expect(await tryAdmit(b)).toEqual({ admitted: true });
    setUsed(b, DEFAULT_QA);
    expect(await tryAdmit(b)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: DEFAULT_QA,
    });
  });

  it('AC-16-2: 删除 qa_daily 覆盖后应恢复默认，但覆盖存在时 GET /quota 与受理都未使用 100', async () => {
    const { d, read } = hooks();
    await putUser(d, UID, 100);
    expect(await read(UID)).toBe(100);

    const a = memCtx();
    setUsed(a, 10);
    expect(qaOf(await getQuota(a)).limit).toBe(100);
    setUsed(a, 99);
    expect(await tryAdmit(a)).toEqual({ admitted: true });

    await deleteUser(d, UID);
    expect(await read(UID)).toBe(DEFAULT_QA);
    expect(await read(OTHER)).toBe(DEFAULT_QA);

    const after = memCtx(a.repo, UID);
    expect(qaOf(await getQuota(after)).limit).toBe(DEFAULT_QA);
    setUsed(after, DEFAULT_QA);
    expect(await tryAdmit(after)).toEqual({
      admitted: false,
      code: 'QUOTA_EXCEEDED',
      status: 429,
      limit: DEFAULT_QA,
    });
    setUsed(after, DEFAULT_QA - 1);
    expect(await tryAdmit(after)).toEqual({ admitted: true });
  });
});
