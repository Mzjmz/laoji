import '@/server/kb/deps';
import { handle, json, readJson } from '@/server/http/respond';
import { authed, getPptProject, updatePptProject } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';

export const GET = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  return json(getPptProject(ctx, db, (await params).projectId));
});

export const PATCH = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  return json(updatePptProject(ctx, db, (await params).projectId, await readJson(req)));
});
