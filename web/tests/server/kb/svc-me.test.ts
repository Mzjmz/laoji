import { describe, expect, it } from 'vitest';
import { ROLE_TEMPLATES, roleTemplate } from '@/server/kb/role-templates';
import { getPublicConfig } from '@/server/kb/services/config';
import { READING_SPACE_NAME, completeOnboarding } from '@/server/kb/services/onboarding';
import { getMe, updateMe } from '@/server/kb/services/profile';
import { QUOTA_KEYS, getQuota } from '@/server/kb/services/quota';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { UID, err, memCtx } from './helpers';

const FILE = '44444444-4444-4444-8444-444444444444';

describe('config', () => {
  it('透出 public_config + feature_questions_enabled，类型兜底', async () => {
    const repo = new MemoryRepo();
    repo.publicConfig = { terms_version: 3, extra: 'x' };
    repo.featureQuestionsEnabled = true;
    expect(await getPublicConfig(repo)).toEqual({
      extra: 'x',
      terms_version: '',
      wechat_login_enabled: false,
      feature_questions_enabled: true,
    });
  });
});

describe('quota', () => {
  it('不返回 export_daily；remaining = limit − (used + reserved)；warn80 仅 jobprep/questions', async () => {
    const ctx = memCtx();
    ctx.repo.usage.set(`${UID}:2026-10-28`, [{ key: 'qa_daily', used: 10, reserved: 5 }]);
    ctx.repo.warns.set(`${UID}:2026-10-28`, ['jobprep_daily']);
    const q = await getQuota(ctx);
    expect(q.date).toBe('2026-10-28');
    expect(q.reset_at).toBe('2026-10-28T16:00:00.000Z');
    expect(q.items.map((i) => i.key)).toEqual([...QUOTA_KEYS]);
    expect(q.items.some((i) => i.key === ('export_daily' as string))).toBe(false);
    expect(q.items[0]).toEqual({
      key: 'qa_daily',
      used: 10,
      reserved: 5,
      limit: 50,
      remaining: 35,
    });
    expect(q.items.find((i) => i.key === 'jobprep_daily')).toMatchObject({ warn80: true });
    expect(q.items.find((i) => i.key === 'questions_daily')).toMatchObject({ warn80: false });
    expect(q.items.find((i) => i.key === 'ppt_daily')).not.toHaveProperty('warn80');
  });
});

describe('profile', () => {
  it('getMe 不返回 status；profile 缺失 401', async () => {
    const ctx = memCtx();
    expect(await getMe(ctx)).not.toHaveProperty('status');
    ctx.repo.profiles.clear();
    expect((await err(getMe(ctx))).status).toBe(401);
  });
  it('updateMe：昵称 trim 1–20；头像须为本人文件；空 patch 400', async () => {
    const ctx = memCtx();
    expect((await updateMe(ctx, { nickname: ' 小王 ' })).nickname).toBe('小王');
    expect((await err(updateMe(ctx, { nickname: 'x'.repeat(21) }))).status).toBe(400);
    expect((await err(updateMe(ctx, { avatar_file_id: FILE }))).details).toEqual({
      field: 'avatar_file_id',
      reason: 'not_found',
    });
    ctx.repo.avatars.set(`${UID}:${FILE}`, 'avatars/k');
    expect((await updateMe(ctx, { avatar_file_id: FILE })).avatar_url).toBe('avatars/k');
    expect((await err(updateMe(ctx, {}))).details).toEqual({
      field: 'body',
      reason: 'empty_patch',
    });
  });
});

describe('onboarding', () => {
  it('岗位模板：三个岗位，分类名 ≤20 字，含「OLAP（ClickHouse）」', () => {
    expect(ROLE_TEMPLATES.map((t) => t.role_key).sort()).toEqual(['bigdata', 'data_dev', 'dw']);
    for (const t of ROLE_TEMPLATES)
      for (const c of t.categories) expect([...c].length).toBeLessThanOrEqual(20);
    expect(ROLE_TEMPLATES.some((t) => t.categories.includes('OLAP（ClickHouse）'))).toBe(true);
  });
  it('建读书系统空间 + 每岗位空间与模板分类；去重；重复提交 409', async () => {
    const ctx = memCtx();
    const spaces = await completeOnboarding(ctx, { roles: ['dw', 'dw'] });
    expect(spaces.map((s) => [s.name, s.is_system])).toEqual([
      [READING_SPACE_NAME, true],
      [roleTemplate('dw')!.name, false],
    ]);
    const cats = await ctx.repo.listCategories(UID, spaces[1].id);
    expect(cats.map((c) => c.name)).toEqual(roleTemplate('dw')!.categories);
    expect((await ctx.repo.getProfile(UID))?.onboarded).toBe(true);
    expect(await err(completeOnboarding(ctx, { roles: [] }))).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'already_onboarded' },
    });
  });
  it('roles 为空 = 跳过（只建读书）；非法值 400', async () => {
    const ctx = memCtx();
    expect((await err(completeOnboarding(ctx, { roles: ['pm'] }))).status).toBe(400);
    expect((await completeOnboarding(ctx, { roles: [] })).map((s) => s.name)).toEqual([
      READING_SPACE_NAME,
    ]);
  });
});
