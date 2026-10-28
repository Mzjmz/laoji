import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { getUserClient } from '@/server/db/supabase';
import { handle, json, readJson } from '@/server/http/respond';
import { createPptProjectOnRepo } from '@/server/ppt/project-service';
import { authed, createPptProject } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';

export const runtime = 'nodejs';

/** POST /ppt/projects。201，范围确认卡片初值。 */
export const POST = handle(async (req: Request) => {
  const body = await readJson(req);
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    return json(
      await createPptProjectOnRepo(ctx, new SupabasePptProjectRepo(getUserClient(req)), body),
      201,
    );
  }
  const { ctx, db } = await authed(req);
  return json(await createPptProject(ctx, db, body), 201);
});
