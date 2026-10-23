import { HttpError, invalid } from '@/server/http/respond';
import type { Ctx } from '../context';
import type { OnboardingPlan, RoleKey } from '../repo/types';
import { roleTemplate } from '../role-templates';
import { asObject, oneOf } from '@/server/http/validate';
import { toSpaceList } from './spaces';

export const READING_SPACE_NAME = '读书';
const ROLE_KEYS = ['bigdata', 'data_dev', 'dw'] as const;

/** 由岗位模板生成落库计划：「读书」系统空间始终创建（无默认分类），每个岗位一个空间 + 模板分类。 */
export function buildOnboardingPlan(roles: RoleKey[]): OnboardingPlan {
  return {
    roles,
    spaces: [
      {
        name: READING_SPACE_NAME,
        type: 'reading',
        role_key: null,
        is_system: true,
        categories: [],
      },
      ...roles.map((k) => {
        const t = roleTemplate(k)!;
        return {
          name: t.name,
          type: 'role' as const,
          role_key: k,
          is_system: false,
          categories: [...t.categories],
        };
      }),
    ],
  };
}

/**
 * POST /me/onboarding（F03）：roles 为空数组表示跳过（只建读书空间）。
 * 重复提交 → 409 STATE_CONFLICT {reason: already_onboarded}；roles 去重、非法值 400。
 */
export async function completeOnboarding(ctx: Ctx, body: unknown) {
  const raw = asObject(body).roles;
  if (!Array.isArray(raw)) throw invalid('roles', 'must_be_array');
  const roles = [...new Set(raw.map((r, i) => oneOf(r, `roles[${i}]`, ROLE_KEYS)))];
  const spaces = await ctx.repo.completeOnboarding(ctx.userId, buildOnboardingPlan(roles));
  if (!spaces) throw new HttpError('STATE_CONFLICT', '已完成引导', { reason: 'already_onboarded' });
  return toSpaceList(ctx, spaces);
}
