import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDeps, registerDepsFactory, setDeps } from '@/server/kb/context';
import { SupabaseCoreRepo, resetConfigCache } from '@/server/kb/repo/supabase';
import { UniqueViolation } from '@/server/kb/repo/types';
import { fake } from './supabase-fake';

const core = (u: ReturnType<typeof fake> | null, svc = fake({}), now?: () => number) =>
  new SupabaseCoreRepo(u ? u.client : null, svc.client, now);

beforeEach(() => resetConfigCache());
afterEach(() => {
  setDeps(null);
  registerDepsFactory(null);
});

describe('SupabaseCoreRepo', () => {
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
