/** 登录后去向（AC-01-7/8、AC-03-2）。路由常量集中在此，FE-1 若出全局路由表再合并。 */
export const ROUTES = {
  login: '/login',
  onboarding: '/onboarding',
  knowledge: '/knowledge',
} as const;
export const afterLoginPath = (r: { is_new_user: boolean; onboarded: boolean }) =>
  r.is_new_user || !r.onboarded ? ROUTES.onboarding : ROUTES.knowledge;
