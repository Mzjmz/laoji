import { redirect } from 'next/navigation';
import { ROUTES } from '@/lib/auth/routes';

/** 根路径进知识库。未登录与未引导由 /knowledge 的 RouteGuard 送走，这里不另写守卫。 */
export default function Home(): never {
  redirect(ROUTES.knowledge);
}
