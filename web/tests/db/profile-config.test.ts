import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { buildOnboardingPlan } from '@/server/kb/services/onboarding';
import { resetConfigCache, SupabaseCoreRepo } from '@/server/kb/repo/supabase';
import { gate, serviceClient, withUsers, type LocalDb } from './local';

/**
 * 真库：profile、引导、公开配置、配额默认与用户覆盖。
 * completeOnboarding 走用户 JWT（auth.uid()）。getPublicConfig / getQuotaLimits 走 service。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只删除本次创建的用户（级联清掉其行）。
 * 不改 public_config / system_config，不改全局 quota_config。
 */
const opened = gate();
const NICK_20 = '测'.repeat(20);
const NICK_21 = '测'.repeat(21);
const DEFAULT_PUBLIC = {
  wechat_login_enabled: false,
  terms_version: '2026-10-v1',
  resume_upload_enabled: true,
};
const DEFAULT_LIMITS = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
  max_input_chars: 20000,
  otp_email_daily: 10,
  otp_ip_hourly: 20,
};

function fail(op: string, code: string | undefined): never {
  throw new Error(`${op} ${code ?? 'failed'}`);
}

async function dbCode(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('db error ')) return message.slice('db error '.length);
    throw error;
  }
  throw new Error('expected db error');
}

async function insertProfile(admin: SupabaseClient, userId: string) {
  const got = await admin.auth.admin.getUserById(userId);
  const email = got.data.user?.email;
  if (got.error || !email) fail('user', got.error?.code);
  const inserted = await admin.from('profile').insert({
    id: userId,
    email,
    agreed_terms_version: '2026-10-v1',
    agreed_at: new Date().toISOString(),
  });
  if (inserted.error) fail('profile', inserted.error.code);
}

async function setUserLimit(admin: SupabaseClient, userId: string, key: string, value: number) {
  const existing = await admin
    .from('quota_config')
    .select('id')
    .eq('key', key)
    .eq('user_id', userId)
    .maybeSingle();
  if (existing.error) fail('limit', existing.error.code);
  const saved = existing.data?.id
    ? await admin.from('quota_config').update({ default_value: value }).eq('id', existing.data.id)
    : await admin.from('quota_config').insert({ key, default_value: value, user_id: userId });
  if (saved.error) fail('limit', saved.error.code);
}

describe('profile 与配置真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('AC-03-2 跳过引导后 onboarded 为 true，再次调用不写新空间', async () => {
    await withUsers(db, async ({ admin, a }) => {
      await insertProfile(admin, a.id);
      const repo = new SupabaseCoreRepo(a.client, admin);
      const before = await repo.getProfile(a.id);
      expect(before?.onboarded).toBe(false);
      expect(before?.target_roles).toEqual([]);

      const skip = buildOnboardingPlan([]);
      const first = await repo.completeOnboarding(a.id, skip);
      expect(first).toHaveLength(1);
      expect(first?.[0]).toMatchObject({
        user_id: a.id,
        name: '读书',
        type: 'reading',
        role_key: null,
        is_system: true,
      });
      const done = await repo.getProfile(a.id);
      expect(done?.onboarded).toBe(true);
      expect(done?.target_roles).toEqual([]);

      const again = await repo.completeOnboarding(a.id, buildOnboardingPlan(['dw']));
      expect(again).toBeNull();
      const still = await repo.getProfile(a.id);
      expect(still?.onboarded).toBe(true);
      expect(still?.target_roles).toEqual([]);
      const spaces = await repo.listSpaces(a.id);
      expect(spaces.map((space) => space.name)).toEqual(['读书']);
      const reading = spaces[0];
      if (!reading) throw new Error('space');
      expect(await repo.listCategories(a.id, reading.id)).toEqual([]);
    });
  }, 30_000);

  it('AC-15-4 昵称 20 字写入成功，另一用户改不了', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      await insertProfile(admin, a.id);
      await insertProfile(admin, b.id);
      const repoA = new SupabaseCoreRepo(a.client, admin);
      const repoB = new SupabaseCoreRepo(b.client, admin);

      const saved = await repoA.updateProfile(a.id, { nickname: NICK_20 });
      expect(saved.nickname).toBe(NICK_20);
      expect((await repoA.getProfile(a.id))?.nickname).toBe(NICK_20);
      expect(await dbCode(() => repoA.updateProfile(a.id, { nickname: NICK_21 }))).toBe('23514');
      expect((await repoA.getProfile(a.id))?.nickname).toBe(NICK_20);

      expect(await repoB.getProfile(a.id)).toBeNull();
      expect(await dbCode(() => repoB.updateProfile(a.id, { nickname: '改' }))).toBe('PGRST116');
      const kept = await admin.from('profile').select('nickname').eq('id', a.id).single();
      if (kept.error) fail('profile', kept.error.code);
      expect(kept.data?.nickname).toBe(NICK_20);
      expect((await repoB.getProfile(b.id))?.nickname).toBeNull();
    });
  }, 30_000);

  it('getPublicConfig 与 getFeatureQuestionsEnabled 读到默认值', async () => {
    const admin = serviceClient(db);
    resetConfigCache();
    try {
      const repo = new SupabaseCoreRepo(null, admin);
      const cfg = await repo.getPublicConfig();
      expect(cfg).toMatchObject(DEFAULT_PUBLIC);
      expect(cfg.daily_budget_usd).toBeUndefined();
      expect(cfg.feature_questions_enabled).toBeUndefined();
      expect(cfg.price_table).toBeUndefined();
      expect(await repo.getFeatureQuestionsEnabled()).toBe(false);
    } finally {
      resetConfigCache();
    }
  }, 30_000);

  it('AC-16-2 他人的 quota_config 覆盖不进入 getQuotaLimits', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const repoA = new SupabaseCoreRepo(a.client, admin);
      const repoB = new SupabaseCoreRepo(b.client, admin);
      expect(await repoA.getQuotaLimits(a.id)).toMatchObject(DEFAULT_LIMITS);
      expect(await repoB.getQuotaLimits(b.id)).toMatchObject(DEFAULT_LIMITS);

      await setUserLimit(admin, b.id, 'qa_daily', 100);
      const afterA = await repoA.getQuotaLimits(a.id);
      const afterB = await repoB.getQuotaLimits(b.id);
      expect(afterA.qa_daily).toBe(50);
      expect(afterB.qa_daily).toBe(100);
      expect(afterA.organize_daily).toBe(30);
      expect(afterB.organize_daily).toBe(30);

      await setUserLimit(admin, a.id, 'ppt_daily', 7);
      expect((await repoA.getQuotaLimits(a.id)).ppt_daily).toBe(7);
      expect((await repoA.getQuotaLimits(a.id)).qa_daily).toBe(50);
      expect((await repoB.getQuotaLimits(b.id)).ppt_daily).toBe(3);
      expect((await repoB.getQuotaLimits(b.id)).qa_daily).toBe(100);
    });
  }, 30_000);
});
