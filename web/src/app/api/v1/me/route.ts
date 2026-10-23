import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { getMe, updateMe } from '@/server/kb/services/profile';

export const runtime = 'nodejs';
export const GET = handle(async (req: Request) =>
  json(await getMe(await requireUser(req, getDeps(req)))),
);
export const PATCH = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await updateMe(ctx, await readJson(req)));
});
