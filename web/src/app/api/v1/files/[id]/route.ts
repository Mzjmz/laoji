import { getDeps, requireUser } from '@/lib/server/context';
import { handle, noContent } from '@/lib/server/http';
import { getResumeDeps, handleDeleteFile } from '@/server/resume';
import { apiErrorResponse } from '@/server/resume/http';

type P = { params: Promise<{ id: string }> };
export const runtime = 'nodejs';
export const DELETE = handle(async (req: Request, { params }: P) => {
  const ctx = await requireUser(req, getDeps());
  const res = await handleDeleteFile(await getResumeDeps(), ctx.userId, (await params).id);
  return res.status === 204 ? noContent() : apiErrorResponse(res);
});
