import '@/server/kb/deps';
import { handle, json } from '@/server/http/respond';
import { authed, generatePptOutline } from '@/server/ppt/projects';

type P = { params: Promise<{ projectId: string }> };
export const runtime = 'nodejs';
/** 大纲同步等待，场景超时 60s，路由留余量。 */
export const maxDuration = 90;

/** POST /ppt/projects/{id}/outline。成功计入 qa_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const { ctx, db } = await authed(req);
  return json(await generatePptOutline(ctx, db, (await params).projectId));
});
