import '@/server/kb/deps';
// TODO(0009): 依赖 onboarding_complete RPC（迁移 0009），0009 合并前本路由先别合。
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { completeOnboarding } from '@/server/kb/services/onboarding';

export const runtime = 'nodejs';
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await completeOnboarding(ctx, await readJson(req)));
});
