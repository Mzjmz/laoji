import '@/server/kb/deps';
// TODO(0009): 依赖 category_reorder RPC（迁移 0009），0009 合并前本路由先别合。
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, noContent, readJson } from '@/server/http/respond';
import { reorderCategories } from '@/server/kb/services/spaces';

type P = { params: Promise<{ spaceId: string }> };
export const runtime = 'nodejs';
export const PUT = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await reorderCategories(ctx, (await params).spaceId, await readJson(req));
  return noContent();
});
