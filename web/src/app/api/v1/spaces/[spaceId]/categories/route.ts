import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createCategory, listCategories } from '@/server/kb/services/spaces';

type P = { params: Promise<{ spaceId: string }> };
export const runtime = 'nodejs';
export const GET = handle(async (req: Request, { params }: P) =>
  json(await listCategories(await requireUser(req, getDeps(req)), (await params).spaceId)),
);
export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await createCategory(ctx, (await params).spaceId, await readJson(req)), 201);
});
