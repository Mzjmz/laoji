import '@/server/kb/deps';
import { after } from 'next/server';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { generatePptFromRepo, generateRepoFor } from '@/server/ppt/generate-service';
import { authed, generatePpt } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 180;

/** POST /ppt/projects/{id}/generate。预扣 ppt_daily。PPT_REPO=supabase 时走 PptProjectRepo。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const projectId = (await params).projectId;
  if (process.env.PPT_REPO === 'supabase') {
    const ctx = await requireUser(req, getDeps(req));
    const project = await generatePptFromRepo(ctx, generateRepoFor(req), projectId, (task) => {
      after(task);
    });
    return json(project, 202);
  }
  const { ctx, db } = await authed(req);
  const project = await generatePpt(ctx, db, projectId, (task) => {
    after(task);
  });
  return json(project, 202);
});
