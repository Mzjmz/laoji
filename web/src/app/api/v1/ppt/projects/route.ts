import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { getUserClient } from '@/server/db/supabase';
import { handle, json, readJson } from '@/server/http/respond';
import { createPptProjectOnRepo } from '@/server/ppt/project-service';
import { authed, createPptProject } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';

export const runtime = 'nodejs';

/** POST /ppt/projects。201，范围确认卡片初值。先鉴权，非法 JSON 对未登录请求返回 401。 */
export const POST = handle(async (req: Request) => {
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    const body = await readJson(req);
    return json(
      await createPptProjectOnRepo(ctx, new SupabasePptProjectRepo(getUserClient(req)), body),
      201,
    );
  }
  const { ctx, db } = await authed(req);
  const body = await readJson(req);
  return json(await createPptProject(ctx, db, body), 201);
});
