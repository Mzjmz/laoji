import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { retryJobCard, retryRepoFor } from '@/server/prep/retry';

type P = { params: Promise<{ jobCardId: string }> };
export const runtime = 'nodejs';
export const maxDuration = 60;

/** POST /job-cards/{id}/retry。只重跑失败步，不另占 jobprep_daily。 */
export const POST = handle(async (req: Request, { params }: P) => {
  const startedAt = Date.now();
  const ctx = await requireUser(req, getDeps(req));
  const { jobCardId } = await params;
  return json(
    await retryJobCard(ctx, jobCardId, {
      deadlineAt: startedAt + maxDuration * 1000,
      repo: retryRepoFor(req),
    }),
    202,
  );
});
