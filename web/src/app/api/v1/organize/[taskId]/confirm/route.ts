import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';
import { confirmOrganize } from '@/server/kb/services/organize';

type P = { params: Promise<{ taskId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 90;

export const POST = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  return json(await confirmOrganize(ctx, (await params).taskId, await readJson(req)), 201);
});
