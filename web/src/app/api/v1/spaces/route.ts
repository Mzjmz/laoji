import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createSpace, listSpaces } from '@/server/kb/services/spaces';

export const runtime = 'nodejs';
export const GET = handle(async (req: Request) =>
  json(await listSpaces(await requireUser(req, getDeps(req)))),
);
export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await createSpace(ctx, await readJson(req)), 201);
});
