import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, noContent, readJson } from '@/server/http/respond';
import { deleteSpace, updateSpace } from '@/server/kb/services/spaces';

type P = { params: Promise<{ spaceId: string }> };
export const runtime = 'nodejs';
export const PATCH = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await updateSpace(ctx, (await params).spaceId, await readJson(req)));
});
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  await deleteSpace(ctx, (await params).spaceId, await readJson(req));
  return noContent();
});
