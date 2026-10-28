import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { getUserClient } from '@/server/db/supabase';
import { handle, json, readJson } from '@/server/http/respond';
import { getPptProjectOnRepo, updatePptProjectOnRepo } from '@/server/ppt/project-service';
import { authed, getPptProject, updatePptProject } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';

export const GET = handle(async (req: Request, { params }: P) => {
  const id = (await params).projectId;
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    return json(await getPptProjectOnRepo(ctx, new SupabasePptProjectRepo(getUserClient(req)), id));
  }
  const { ctx, db } = await authed(req);
  return json(getPptProject(ctx, db, id));
});

/** 先鉴权再读请求体。未登录的非法 JSON 返回 401。 */
export const PATCH = handle(async (req: Request, { params }: P) => {
  const id = (await params).projectId;
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    const body = await readJson(req);
    return json(
      await updatePptProjectOnRepo(ctx, new SupabasePptProjectRepo(getUserClient(req)), id, body),
    );
  }
  const { ctx, db } = await authed(req);
  const body = await readJson(req);
  return json(updatePptProject(ctx, db, id, body));
});
