import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, noContent } from '@/server/http/respond';
import { getResumeDeps, handleDeleteFile } from '@/server/resume';
import { apiErrorResponse } from '@/server/resume/http';

type P = { params: Promise<{ id: string }> };
export const runtime = 'nodejs';
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps(req));
  const res = await handleDeleteFile(await getResumeDeps(), ctx.userId, (await params).id);
  return res.status === 204 ? noContent() : apiErrorResponse(res);
});
