import '@/server/kb/deps';
import { after } from 'next/server';
import { handle, json } from '@/server/http/respond';
import { authed, generatePpt } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 180;

export const POST = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  const project = await generatePpt(ctx, db, (await params).projectId, (task) => {
    after(task);
  });
  return json(project, 202);
});
