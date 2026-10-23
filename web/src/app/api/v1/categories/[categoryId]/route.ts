import '@/server/kb/deps';
// TODO(0009): DELETE 依赖 category_delete_move RPC（迁移 0009），0009 合并前本路由先别合。
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, noContent, readJson } from '@/server/http/respond';
import { deleteCategory, renameCategory } from '@/server/kb/services/spaces';

type P = { params: Promise<{ categoryId: string }> };
export const runtime = 'nodejs';
export const PATCH = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await renameCategory(ctx, (await params).categoryId, await readJson(req)));
});
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await deleteCategory(ctx, (await params).categoryId, await readJson(req, true));
  return noContent();
});
