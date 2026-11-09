import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/server/profile/avatar', () => ({
  bindAvatar: vi.fn(),
  signAvatarUrl: vi.fn(),
}));

import { getDeps, registerDepsFactory, setDeps } from '@/server/kb/context';
import { SupabaseCoreRepo, resetConfigCache } from '@/server/kb/repo/supabase';
import {
  UniqueViolation,
  type JobprepRetryReservation,
  type OnboardingPlan,
} from '@/server/kb/repo/types';
import { fake } from './supabase-fake';

/** 0009 的业务码在 P0001 的 message 里。 */
const p0001 = (message: string) =>
  ({ error: { code: 'P0001', message } }) as { error: { code: string } };

const plan: OnboardingPlan = {
  roles: ['dw'],
  spaces: [{ name: '读书', type: 'reading', role_key: null, is_system: true, categories: [] }],
};

const core = (u: ReturnType<typeof fake> | null, svc = fake({}), now?: () => number) =>
  new SupabaseCoreRepo(u ? u.client : null, svc.client, now);

beforeEach(() => resetConfigCache());
afterEach(() => {
  setDeps(null);
  registerDepsFactory(null);
});

describe('SupabaseCoreRepo', () => {
  it('getCategoriesByIds：空列表不查库，有 id 走 in', async () => {
    const u = fake({ category: { data: [{ id: 'c' }] } });
    const repo = core(u);
    expect(await repo.getCategoriesByIds('u1', [])).toEqual([]);
    expect(u.log).toHaveLength(0);
    expect(await repo.getCategoriesByIds('u1', ['c'])).toEqual([{ id: 'c' }]);
    expect(u.log.some((l) => l.startsWith('category.in'))).toBe(true);
  });

  it('/config/public 60 秒缓存：60 秒内不重复查库，过期后重查', async () => {
    let t = 0;
    let hits = 0;
    const svc = fake({
      public_config: () => {
        hits++;
        return { data: [{ key: 'terms_version', value: 'v1' }] };
      },
      system_config: { data: { value: true } },
    });
    const repo = core(null, svc, () => t);
    expect(await repo.getPublicConfig()).toEqual({ terms_version: 'v1' });
    expect(await repo.getFeatureQuestionsEnabled()).toBe(true);
    t = 59_999;
    await repo.getPublicConfig();
    expect(hits).toBe(1);
    t = 60_000;
    await repo.getPublicConfig();
    expect(hits).toBe(2);
  });
  it('/config/public 并发未命中只回源一次（cfg 与 questions 并行读）', async () => {
    let hits = 0;
    const svc = fake({
      public_config: () => {
        hits++;
        return { data: [{ key: 'terms_version', value: 'v2' }] };
      },
      system_config: { data: { value: false } },
    });
    const repo = core(null, svc, () => 0);
    const [cfg, q] = await Promise.all([repo.getPublicConfig(), repo.getFeatureQuestionsEnabled()]);
    expect(cfg).toEqual({ terms_version: 'v2' });
    expect(q).toBe(false);
    expect(hits).toBe(1);
  });
  it('/config/public 回源失败不写缓存，下次重试', async () => {
    let hits = 0;
    const svc = fake({
      public_config: () => {
        hits++;
        return hits === 1
          ? { data: null, error: { code: '08006' } }
          : { data: [{ key: 'terms_version', value: 'v3' }] };
      },
      system_config: { data: null },
    });
    const repo = core(null, svc, () => 0);
    await expect(repo.getPublicConfig()).rejects.toThrow();
    expect(await repo.getPublicConfig()).toEqual({ terms_version: 'v3' });
    expect(hits).toBe(2);
  });
  it('entries_max：数字原样返回；缺行或非数字返回 null（不限制）', async () => {
    const max = (value: unknown) =>
      core(
        null,
        fake({ system_config: { data: value === undefined ? null : { value } } }),
      ).getEntriesMax();
    expect(await max(10000)).toBe(10000);
    expect(await max(undefined)).toBeNull();
    expect(await max('x')).toBeNull();
    expect(await max(null)).toBeNull();
  });
  it('唯一冲突 23505 → UniqueViolation；其他错误只带 code', async () => {
    const repo = core(fake({ space: { data: null, error: { code: '23505' } } }));
    await expect(
      repo.insertSpace({
        user_id: 'u1',
        name: 'a',
        type: 'custom',
        role_key: null,
        description: null,
        icon: null,
        sort: 0,
        is_system: false,
      }),
    ).rejects.toBeInstanceOf(UniqueViolation);
    const e = core(fake({ space: { data: null, error: { code: '42501' } } }));
    await expect(e.listSpaces('u1')).rejects.toThrow('db error 42501');
  });
  it('分类排序走 category_reorder RPC（原子）', async () => {
    const u = fake({ 'rpc:category_reorder': { data: true } });
    expect(await core(u).reorderCategories('u1', 's1', ['a', 'b'])).toBe(true);
    expect(u.log).toContain('rpc:category_reorder:{"p_space":"s1","p_ids":["a","b"]}');
  });
  it('category_reorder：VALIDATION_ERROR 映射为集合不匹配，NOT_FOUND 为 404', async () => {
    const bad = fake({ 'rpc:category_reorder': p0001('VALIDATION_ERROR') });
    await expect(core(bad).reorderCategories('u1', 's1', ['a'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
      details: { field: 'category_ids', reason: 'must_match_space_categories' },
    });
    const missing = fake({ 'rpc:category_reorder': p0001('NOT_FOUND') });
    await expect(core(missing).reorderCategories('u1', 's1', ['a'])).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: '内容不存在或已删除',
    });
  });
  it('onboarding_complete：参数与行；空集合返回 null（服务层再转 STATE_CONFLICT）', async () => {
    const spaces = [{ id: 's1', name: '读书' }];
    const u = fake({ 'rpc:onboarding_complete': { data: spaces } });
    expect(await core(u).completeOnboarding('u1', plan)).toEqual(spaces);
    expect(u.log).toContain(
      `rpc:onboarding_complete:${JSON.stringify({ p_roles: plan.roles, p_spaces: plan.spaces })}`,
    );
    const again = fake({ 'rpc:onboarding_complete': { data: [] } });
    expect(await core(again).completeOnboarding('u1', plan)).toBeNull();
  });
  it('onboarding_complete：CONFLICT_NAME_EXISTS / NOT_FOUND / VALIDATION_ERROR', async () => {
    const run = (message: string) =>
      core(fake({ 'rpc:onboarding_complete': p0001(message) })).completeOnboarding('u1', plan);
    await expect(run('CONFLICT_NAME_EXISTS')).rejects.toMatchObject({
      code: 'CONFLICT_NAME_EXISTS',
      message: '名称已存在',
    });
    await expect(run('NOT_FOUND')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('VALIDATION_ERROR')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
    });
  });
  it('space_soft_delete：参数；FORBIDDEN / NOT_FOUND / UNAUTHORIZED；其它码只带 code', async () => {
    const ok = fake({});
    await core(ok).softDeleteSpace('u1', 's1');
    expect(ok.log).toContain('rpc:space_soft_delete:{"p_space":"s1"}');
    const run = (message: string) =>
      core(fake({ 'rpc:space_soft_delete': p0001(message) })).softDeleteSpace('u1', 's1');
    await expect(run('FORBIDDEN')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '系统空间不可删除',
    });
    await expect(run('NOT_FOUND')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('UNAUTHORIZED')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: '登录已过期，请重新登录',
    });
    await expect(run('NOPE')).rejects.toThrow('db error P0001');
    await expect(
      core(fake({ 'rpc:space_soft_delete': { error: { code: '42501' } } })).softDeleteSpace(
        'u1',
        's1',
      ),
    ).rejects.toThrow('db error 42501');
  });
  it('category_delete_move：参数；NOT_FOUND / VALIDATION_ERROR', async () => {
    const ok = fake({ 'rpc:category_delete_move': { data: 2 } });
    await core(ok).moveEntries('u1', 'c1', 'c2');
    expect(ok.log).toContain('rpc:category_delete_move:{"p_category":"c1","p_target":"c2"}');
    const run = (message: string) =>
      core(fake({ 'rpc:category_delete_move': p0001(message) })).moveEntries('u1', 'c1', 'c2');
    await expect(run('NOT_FOUND')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('VALIDATION_ERROR')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
    });
  });
  it('配额上限：用户覆盖默认值', async () => {
    const svc = fake({
      quota_config: {
        data: [
          { key: 'qa_daily', default_value: 20, user_id: null },
          { key: 'qa_daily', default_value: 50, user_id: 'u1' },
          { key: 'ppt_daily', default_value: 3, user_id: null },
        ],
      },
    });
    expect(await core(null, svc).getQuotaLimits('u1')).toEqual({ qa_daily: 50, ppt_daily: 3 });
  });
  it('需要用户身份的方法没有用户客户端时报错', async () => {
    await expect(core(null).listSpaces('u1')).rejects.toThrow('user client required');
  });
  it('失败步重试账本读写 quota_reservation，不调用 quota_reserve', async () => {
    const row: JobprepRetryReservation = {
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      jobCardId: '33333333-3333-4333-8333-333333333333',
      quotaDate: '2026-10-28',
      status: 'reserved',
      phase: 'awaiting_retry',
      leaseToken: '44444444-4444-4444-8444-444444444444',
      expiresAt: '2026-10-28T16:00:00.000Z',
      step2FailedAt: '2026-10-28T02:00:00.000Z',
      releaseReason: null,
    };
    const stored = {
      id: row.id,
      user_id: row.userId,
      job_card_id: row.jobCardId,
      quota_date: row.quotaDate,
      status: row.status,
      phase: row.phase,
      lease_token: row.leaseToken,
      expires_at: row.expiresAt,
      step2_failed_at: row.step2FailedAt,
      release_reason: row.releaseReason,
    };
    let calls = 0;
    const svc = fake({
      quota_reservation: () => {
        calls += 1;
        // save 先按 id、再按本卡 reserved 查找。都没有才 upsert。get 再读到这一行。
        if (calls <= 2) return { data: null };
        return { data: stored };
      },
    });
    const repo = core(null, svc);
    await repo.saveJobprepRetryReservation(row);
    expect(svc.log.some((line) => line.startsWith('quota_reservation.upsert('))).toBe(true);
    expect(svc.log.join('\n')).not.toContain('quota_reserve');
    expect(await repo.getJobprepRetryReservation(row.userId, row.jobCardId)).toEqual(row);
  });

  it('countJdAnalyzeStepRetries 用 service 读 event，按用户、上海日窗口和 props.job_card_id', async () => {
    const since = '2026-10-27T16:00:00.000Z';
    const until = '2026-10-28T16:00:00.000Z';
    const user = fake({});
    const svc = fake({ event: { count: 4 } });
    const repo = core(user, svc);
    expect(await repo.countJdAnalyzeStepRetries('u1', since, until, 'card-1')).toBe(4);
    expect(user.log).toEqual([]);
    expect(svc.log[0]).toBe('from:event');
    expect(svc.log).toContain('event.select(["id",{"count":"exact","head":true}])');
    expect(svc.log).toContain('event.eq(["user_id","u1"])');
    expect(svc.log).toContain('event.eq(["name","jd_analyze_step_retry"])');
    expect(svc.log).toContain(`event.gte(["created_at","${since}"])`);
    expect(svc.log).toContain(`event.lt(["created_at","${until}"])`);
    expect(svc.log).toContain('event.contains(["props",{"job_card_id":"card-1"}])');

    const userOnly = fake({ event: { count: 11 } });
    expect(await core(null, userOnly).countJdAnalyzeStepRetries('u1', since, until)).toBe(11);
    expect(userOnly.log.some((line) => line.startsWith('event.contains'))).toBe(false);

    const empty = fake({ event: { data: null } });
    expect(await core(null, empty).countJdAnalyzeStepRetries('u1', since, until)).toBe(0);
    const broken = fake({ event: { error: { code: '42501' } } });
    await expect(core(null, broken).countJdAnalyzeStepRetries('u1', since, until)).rejects.toThrow(
      'db error 42501',
    );
  });
});

describe('kb/deps 注册', () => {
  it('导入 deps 后 getDeps 走 Supabase 工厂（缺环境变量 → INTERNAL_ERROR，而非未注册）', async () => {
    registerDepsFactory(null);
    expect(() => getDeps()).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR' }));
    await import('@/server/kb/deps');
    const env = { ...process.env };
    process.env.SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc';
    try {
      const d = getDeps();
      expect(typeof d.repo.getEntry).toBe('function');
      expect(typeof d.repo.listSpaces).toBe('function');
    } finally {
      process.env = env;
    }
  });
});
