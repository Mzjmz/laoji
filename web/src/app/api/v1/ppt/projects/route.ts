import '@/server/kb/deps';
import { handle, json, readJson } from '@/server/http/respond';
import { authed, createPptProject } from '@/server/ppt/projects';

export const runtime = 'nodejs';

/** POST /ppt/projects。201，范围确认卡片初值。 */
export const POST = handle(async (req: Request) => {
  const { ctx, db } = await authed(req);
  return json(await createPptProject(ctx, db, await readJson(req)), 201);
});
