import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { withDeadline } from '@/server/llm/deadline';
import { generatePptOutlineFromRepo, outlineRepoFor } from '@/server/ppt/outline-service';
import { authed, generatePptOutline } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';
/** 大纲走 bridge。maxDuration 与 deadlineAt 同为 15 分钟。 */
export const maxDuration = 900;

/** POST /ppt/projects/{id}/outline。成功计入 qa_daily。PPT_REPO=supabase 时走 PptProjectRepo。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const deadlineAt = startedAt + maxDuration * 1000;
  const projectId = (await params).projectId;
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = withDeadline(await requireUser(req, getDeps(req)), deadlineAt);
    return json(await generatePptOutlineFromRepo(ctx, outlineRepoFor(req), projectId));
  }
  const { ctx, db } = await authed(req);
  return json(await generatePptOutline(withDeadline(ctx, deadlineAt), db, projectId));
});
