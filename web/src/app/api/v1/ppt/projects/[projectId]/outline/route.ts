import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { generatePptOutlineFromRepo, outlineRepoFor } from '@/server/ppt/outline-service';
import { authed, generatePptOutline } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';
/** 大纲同步等待，场景超时 60s，路由留余量。 */
export const maxDuration = 90;

/** POST /ppt/projects/{id}/outline。成功计入 qa_daily。PPT_REPO=supabase 时走 PptProjectRepo。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const projectId = (await params).projectId;
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    return json(await generatePptOutlineFromRepo(ctx, outlineRepoFor(req), projectId));
  }
  const { ctx, db } = await authed(req);
  return json(await generatePptOutline(ctx, db, projectId));
});
