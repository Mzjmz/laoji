import { HttpError, invalid } from '@/server/http/respond';
import type { Ctx } from '../context';
import type { ProfileRow } from '../repo/types';
import { asObject, str, uuid } from '@/server/http/validate';

export function toProfile(p: ProfileRow) {
  return {
    id: p.id,
    email: p.email,
    nickname: p.nickname,
    avatar_url: p.avatar_url,
    target_roles: p.target_roles,
    onboarded: p.onboarded,
    created_at: p.created_at,
  };
}

export async function getMe(ctx: Ctx) {
  const p = await ctx.repo.getProfile(ctx.userId);
  if (!p) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  return toProfile(p);
}

/** PATCH /me（F15 设置）：昵称 1–20 字（去首尾空格后），头像需为本人已上传文件。 */
export async function updateMe(ctx: Ctx, body: unknown) {
  const b = asObject(body);
  const patch: { nickname?: string; avatar_url?: string } = {};
  if (b.nickname !== undefined)
    patch.nickname = str(b.nickname, 'nickname', { min: 1, max: 20, trim: true });
  if (b.avatar_file_id !== undefined) {
    const url = await ctx.repo.resolveAvatarUrl(
      ctx.userId,
      uuid(b.avatar_file_id, 'avatar_file_id'),
    );
    if (!url) throw invalid('avatar_file_id', 'not_found');
    patch.avatar_url = url;
  }
  if (Object.keys(patch).length === 0) throw invalid('body', 'empty_patch');
  return toProfile(await ctx.repo.updateProfile(ctx.userId, patch));
}
