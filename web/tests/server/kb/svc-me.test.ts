import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invalid, notFound } from '@/server/http/respond';
import { ROLE_TEMPLATES, roleTemplate } from '@/server/kb/role-templates';
import { getPublicConfig } from '@/server/kb/services/config';
import { READING_SPACE_NAME, completeOnboarding } from '@/server/kb/services/onboarding';
import { getMe, updateMe } from '@/server/kb/services/profile';
import { QUOTA_KEYS, getQuota, quotaResponseSchema } from '@/server/kb/services/quota';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { bindAvatar, releaseAvatar, signAvatarUrl } from '@/server/profile/avatar';
import { UID, err, memCtx } from './helpers';

vi.mock('@/server/profile/avatar', () => ({
  bindAvatar: vi.fn(),
  releaseAvatar: vi.fn(async () => undefined),
  signAvatarUrl: vi.fn(),
}));

const SIGNED = 'https://signed.example/avatar?token=t';

const FILE = '44444444-4444-4444-8444-444444444444';

describe('config', () => {
  it('透出 public_config + feature_questions_enabled，类型兜底', async () => {
    const repo = new MemoryRepo();
    repo.publicConfig = { terms_version: 3, extra: 'x' };
    repo.featureQuestionsEnabled = true;
    expect(await getPublicConfig(repo)).toEqual({
      terms_version: '',
      wechat_login_enabled: false,
      feature_questions_enabled: true,
    });
  });
});

describe('quota', () => {
  it('返回六项；remaining = limit − (used + reserved)；每项都有 warn80', async () => {
    const ctx = memCtx();
    ctx.repo.usage.set(`${UID}:2026-10-28`, [
      { key: 'qa_daily', used: 10, reserved: 5 },
      { key: 'export_daily', used: 1, reserved: 0 },
    ]);
    ctx.repo.warns.set(`${UID}:2026-10-28`, ['jobprep_daily']);
    const q = await getQuota(ctx);
    expect(quotaResponseSchema.parse(q)).toEqual(q);
    expect(q.date).toBe('2026-10-28');
    expect(q.reset_at).toBe('2026-10-28T16:00:00.000Z');
    expect(q.items.map((i) => i.key)).toEqual([...QUOTA_KEYS]);
    expect(q.items.find((i) => i.key === 'export_daily')).toEqual({
      key: 'export_daily',
      used: 1,
      reserved: 0,
      limit: 5,
      remaining: 4,
      warn80: false,
    });
    expect(q.items[0]).toEqual({
      key: 'qa_daily',
      used: 10,
      reserved: 5,
      limit: 50,
      remaining: 35,
      warn80: false,
    });
    expect(q.items.find((i) => i.key === 'jobprep_daily')).toMatchObject({ warn80: true });
    expect(q.items.find((i) => i.key === 'questions_daily')).toMatchObject({ warn80: false });
    expect(q.items.find((i) => i.key === 'organize_daily')).toMatchObject({ warn80: false });
    expect(q.items.find((i) => i.key === 'ppt_daily')).toMatchObject({ warn80: false });
    expect(q.items.every((i) => typeof i.warn80 === 'boolean')).toBe(true);
  });

  it('export_daily warn80：低于 80% 为 false，达到或超过 80% 为 true', async () => {
    const ctx = memCtx();
    const key = `${UID}:2026-10-28`;
    const item = async () => (await getQuota(ctx)).items.find((i) => i.key === 'export_daily');

    ctx.repo.usage.set(key, [{ key: 'export_daily', used: 3, reserved: 0 }]);
    expect(await item()).toMatchObject({ used: 3, reserved: 0, limit: 5, warn80: false });

    ctx.repo.usage.set(key, [{ key: 'export_daily', used: 4, reserved: 0 }]);
    expect(await item()).toMatchObject({ used: 4, reserved: 0, limit: 5, warn80: true });

    // v2.7.7：used 2 低于 max(1, floor(5*0.8))=4，reserved 2 不计入。
    ctx.repo.usage.set(key, [{ key: 'export_daily', used: 2, reserved: 2 }]);
    expect(await item()).toMatchObject({ used: 2, reserved: 2, limit: 5, warn80: false });

    ctx.repo.usage.set(key, [{ key: 'export_daily', used: 1, reserved: 0 }]);
    ctx.repo.warns.set(key, ['export_daily']);
    expect(await item()).toMatchObject({ used: 1, reserved: 0, limit: 5, warn80: true });
  });

  it('ppt_daily=3 第 2 次 warn80；达线或 warn log 对六项同口径，释放不撤回', async () => {
    const ctx = memCtx();
    const key = `${UID}:2026-10-28`;
    const byKey = async (k: string) => (await getQuota(ctx)).items.find((i) => i.key === k);

    ctx.repo.usage.set(key, [
      { key: 'ppt_daily', used: 1, reserved: 0 },
      { key: 'organize_daily', used: 24, reserved: 0 },
    ]);
    expect(await byKey('ppt_daily')).toMatchObject({ used: 1, limit: 3, warn80: false });
    expect(await byKey('organize_daily')).toMatchObject({ used: 24, limit: 30, warn80: true });

    // v2.7.7：used 1 低于 ppt 线 2，reserved 1 不计入。
    ctx.repo.usage.set(key, [{ key: 'ppt_daily', used: 1, reserved: 1 }]);
    expect(await byKey('ppt_daily')).toMatchObject({
      used: 1,
      reserved: 1,
      limit: 3,
      warn80: false,
    });

    ctx.repo.usage.set(key, [{ key: 'qa_daily', used: 0, reserved: 0 }]);
    ctx.repo.warns.set(key, ['qa_daily']);
    expect(await byKey('qa_daily')).toMatchObject({ used: 0, reserved: 0, warn80: true });
  });
});

describe('profile', () => {
  beforeEach(() => {
    vi.mocked(bindAvatar).mockReset();
    vi.mocked(releaseAvatar).mockReset();
    vi.mocked(releaseAvatar).mockResolvedValue(undefined);
    vi.mocked(signAvatarUrl).mockReset();
    vi.mocked(signAvatarUrl).mockImplementation(async (ref) => {
      if (!ref || typeof ref !== 'object' || !ref.avatar_file_id) return null;
      return SIGNED;
    });
  });

  it('getMe 现签；未绑定为 null；不返回 status；profile 缺失 401', async () => {
    const ctx = memCtx();
    const row = ctx.repo.profiles.get(UID)!;
    row.avatar_url = 'https://stale.example/old';
    row.avatar_file_id = FILE;
    const me = await getMe(ctx);
    expect(me.avatar_url).toBe(SIGNED);
    expect(me).not.toHaveProperty('status');
    expect(vi.mocked(signAvatarUrl)).toHaveBeenCalledWith({ id: UID, avatar_file_id: FILE });

    row.avatar_file_id = null;
    vi.mocked(signAvatarUrl).mockClear();
    expect((await getMe(ctx)).avatar_url).toBeNull();
    expect(vi.mocked(signAvatarUrl)).toHaveBeenCalledWith({ id: UID, avatar_file_id: null });

    ctx.repo.profiles.clear();
    expect((await err(getMe(ctx))).status).toBe(401);
  });

  it('昵称 trim 1–20；不带 avatar_file_id 不调用 bindAvatar；空 patch 400', async () => {
    const ctx = memCtx();
    expect((await updateMe(ctx, { nickname: ' 小王 ' })).nickname).toBe('小王');
    expect(vi.mocked(bindAvatar)).not.toHaveBeenCalled();
    expect((await err(updateMe(ctx, { nickname: 'x'.repeat(21) }))).status).toBe(400);
    expect(vi.mocked(bindAvatar)).not.toHaveBeenCalled();
    expect((await err(updateMe(ctx, {}))).details).toEqual({
      field: 'body',
      reason: 'empty_patch',
    });
  });

  it('文件缺失或他人文件透传 404，且不写昵称', async () => {
    const ctx = memCtx();
    vi.mocked(bindAvatar).mockRejectedValue(notFound());
    expect(await err(updateMe(ctx, { nickname: '小王', avatar_file_id: FILE }))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(vi.mocked(bindAvatar)).toHaveBeenCalledWith(UID, FILE);
    expect(ctx.repo.profiles.get(UID)?.nickname).toBeNull();
  });

  it('格式不对透传 400（非 uuid / not_avatar）', async () => {
    const ctx = memCtx();
    vi.mocked(bindAvatar).mockRejectedValue(invalid('avatar_file_id', 'must_be_uuid'));
    expect(await err(updateMe(ctx, { avatar_file_id: 'nope' }))).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: { field: 'avatar_file_id', reason: 'must_be_uuid' },
    });
    expect(vi.mocked(bindAvatar)).toHaveBeenCalledWith(UID, 'nope');

    vi.mocked(bindAvatar).mockRejectedValue(invalid('avatar_file_id', 'not_avatar'));
    expect(await err(updateMe(ctx, { avatar_file_id: FILE }))).toMatchObject({
      status: 400,
      details: { field: 'avatar_file_id', reason: 'not_avatar' },
    });
    expect(vi.mocked(bindAvatar)).toHaveBeenCalledWith(UID, FILE);
  });

  it('绑定成功后 avatar_url 为现签 URL，bindAvatar(userId, fileId)', async () => {
    const ctx = memCtx();
    const row = ctx.repo.profiles.get(UID)!;
    row.avatar_url = 'https://stale.example/old';
    vi.mocked(bindAvatar).mockImplementation(async (userId, fileId) => {
      const cur = ctx.repo.profiles.get(userId);
      if (cur) ctx.repo.profiles.set(userId, { ...cur, avatar_file_id: fileId });
    });
    const me = await updateMe(ctx, { avatar_file_id: FILE, nickname: ' 小王 ' });
    expect(me.avatar_url).toBe(SIGNED);
    expect(me.nickname).toBe('小王');
    expect(vi.mocked(bindAvatar)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bindAvatar)).toHaveBeenCalledWith(UID, FILE);
    expect(vi.mocked(signAvatarUrl)).toHaveBeenCalledWith({ id: UID, avatar_file_id: FILE });
    expect(ctx.repo.profiles.get(UID)?.avatar_url).toBe('https://stale.example/old');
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

  it('avatar_file_id=null 直接清空列，不调用 bindAvatar', async () => {
    const ctx = memCtx();
    const row = ctx.repo.profiles.get(UID)!;
    row.avatar_file_id = FILE;
    row.avatar_url = 'https://stale.example/old';
    const me = await updateMe(ctx, { avatar_file_id: null });
    expect(vi.mocked(bindAvatar)).not.toHaveBeenCalled();
    expect(vi.mocked(releaseAvatar)).toHaveBeenCalledWith(UID, FILE);
    expect(me.avatar_url).toBeNull();
    expect(ctx.repo.profiles.get(UID)?.avatar_file_id).toBeNull();
    expect(ctx.repo.profiles.get(UID)?.avatar_url).toBeNull();
  });

  it('签名失败时 avatar_url 降级为 null，不抛错', async () => {
    const ctx = memCtx();
    ctx.repo.profiles.get(UID)!.avatar_file_id = FILE;
    vi.mocked(signAvatarUrl).mockRejectedValueOnce(new Error('sign failed'));
    expect((await getMe(ctx)).avatar_url).toBeNull();
  });
});
