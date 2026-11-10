import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { createOrganize, listUnconfirmedOrganize } from '@/server/kb/services/organize';

export const runtime = 'nodejs';
/** 整理同步等待，路由最长 90s（契约写 60s，留余量）。 */
export const maxDuration = 90;

export const GET = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await listUnconfirmedOrganize(ctx));
});

export const POST = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await createOrganize(ctx, await readJson(req)));
});
