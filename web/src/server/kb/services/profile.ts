import { HttpError, invalid } from '@/server/http/respond';
import { bindAvatar, releaseAvatar, signAvatarUrl } from '@/server/profile/avatar';
import type { Ctx } from '../context';
import type { ProfileRow } from '../repo/types';
import { asObject, str } from '@/server/http/validate';

/** 响应头像为现签 URL。只提交 id 与 avatar_file_id，不把库存 avatar_url 交给签名。 */
export async function toProfile(p: ProfileRow) {
  return {
    id: p.id,
    email: p.email,
    nickname: p.nickname,
    // 签名失败不影响 /me：降级为 null。
    avatar_url: await signAvatarUrl({ id: p.id, avatar_file_id: p.avatar_file_id }).catch(
      () => null,
    ),
    target_roles: p.target_roles,
    onboarded: p.onboarded,
    created_at: p.created_at,
  };
}

export async function getMe(ctx: Ctx) {
  const p = await ctx.repo.getProfile(ctx.userId);
  if (!p) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  return await toProfile(p);
}

/** 昵称超长才补 resource=profile。过短与类型错误仍只有 field、reason。 */
function nicknameOf(v: unknown): string {
  try {
    return str(v, 'nickname', { min: 1, max: 20, trim: true });
  } catch (e) {
    if (
      e instanceof HttpError &&
      e.code === 'VALIDATION_ERROR' &&
      typeof e.details?.reason === 'string' &&
      e.details.reason.startsWith('max_length')
    ) {
      throw new HttpError(e.code, e.message, { ...e.details, resource: 'profile' });
    }
    throw e;
  }
}

/** PATCH /me（F15 设置）：昵称 1–20 字（去首尾空格后）。头像只绑 file id，URL 现签。 */
export async function updateMe(ctx: Ctx, body: unknown) {
  const b = asObject(body);
  const patch: { nickname?: string; avatar_file_id?: null; avatar_url?: null } = {};
  if (b.nickname !== undefined) patch.nickname = nicknameOf(b.nickname);
  const fileId = b.avatar_file_id;
  if (fileId === undefined && patch.nickname === undefined) throw invalid('body', 'empty_patch');
  let releaseId: string | null = null;
  if (fileId === null) {
    // 清空头像：先记下旧 file id。列置空成功后再软删，不走 bindAvatar。
    const current = await ctx.repo.getProfile(ctx.userId);
    const previous = current?.avatar_file_id;
    releaseId = typeof previous === 'string' ? previous : null;
    patch.avatar_file_id = null;
    patch.avatar_url = null;
  } else if (fileId !== undefined) {
    // 404 / 400 由 bindAvatar 抛出，不在这里改写成 not_found。
    await bindAvatar(ctx.userId, typeof fileId === 'string' ? fileId : '');
  }
  if (Object.keys(patch).length > 0) await ctx.repo.updateProfile(ctx.userId, patch);
  if (releaseId) await releaseAvatar(ctx.userId, releaseId);
  const p = await ctx.repo.getProfile(ctx.userId);
  if (!p) throw new HttpError('UNAUTHORIZED', '登录已过期，请重新登录');
  return await toProfile(p);
}
